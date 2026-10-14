import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ChatService } from './chat.service';
import { NotificationService } from '../notification/notification.service';
import { ModerationService } from '../moderation/moderation.service';
import { FlagSeverity } from '../moderation/schemas/text-flag.schema';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { Match, MatchDocument } from '../match/schemas/match.schema';
import { MessageType } from './schemas/message.schema';
import { isAccountUsable, ACCOUNT_SUSPENDED } from '../../common/utils/account-status';

interface AuthSocket extends Socket {
  data: {
    userId: string;
    user: any;
  };
}

type Ack = { ok: true; [key: string]: any } | { ok: false; error: string };

@WebSocketGateway({
  namespace: '/chat',
  cors: { origin: '*', credentials: true },
  transports: ['websocket', 'polling'],
})
export class ChatGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer() server: Server;
  private readonly logger = new Logger(ChatGateway.name);

  // Track online users: userId → Set<socketId>
  private onlineUsers = new Map<string, Set<string>>();

  constructor(
    private chatService: ChatService,
    private notificationService: NotificationService,
    private moderationService: ModerationService,
    private jwtService: JwtService,
    private configService: ConfigService,
    @InjectModel(User.name) private userModel: Model<UserDocument>,
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Match.name) private matchModel: Model<MatchDocument>,
  ) {}

  afterInit() {
    this.logger.log('💬 Chat WebSocket Gateway initialized');
  }

  // ── Connection lifecycle ──────────────────────────────────────────
  async handleConnection(client: AuthSocket) {
    let payload: any;
    try {
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.replace('Bearer ', '');
      if (!token) throw new Error('No token provided');
      payload = this.jwtService.verify(token, {
        secret: this.configService.get<string>('JWT_SECRET'),
      });
    } catch (err) {
      return this.rejectConnection(client, 'TOKEN_INVALID', 'Authentication failed');
    }

    // Banned / deactivated / deleted accounts can't connect, whatever their token says
    const user = await this.userModel
      .findById(payload.sub)
      .select('isActive isBanned banExpiresAt')
      .lean()
      .catch(() => null);
    if (!user) return this.rejectConnection(client, 'TOKEN_INVALID', 'Authentication failed');
    if (!isAccountUsable(user)) return this.rejectConnection(client, ACCOUNT_SUSPENDED, 'Account suspended');

    const userId = payload.sub;
    client.data.userId = userId;
    client.data.user = payload;

    if (!this.onlineUsers.has(userId)) {
      this.onlineUsers.set(userId, new Set());
    }
    this.onlineUsers.get(userId).add(client.id);

    // Personal room for direct delivery
    client.join(`user:${userId}`);

    await this.profileModel
      .findOneAndUpdate({ userId: new Types.ObjectId(userId) }, { lastActive: new Date() })
      .catch(() => {});

    this.logger.log(`✅ Client connected: ${client.id} (user: ${userId})`);

    // Presence goes to matches only
    await this.emitToMatches(userId, 'user:online', { userId });
  }

  async handleDisconnect(client: AuthSocket) {
    const userId = client.data?.userId;
    if (userId) {
      const sockets = this.onlineUsers.get(userId);
      if (sockets) {
        sockets.delete(client.id);
        if (sockets.size === 0) {
          this.onlineUsers.delete(userId);
          await this.emitToMatches(userId, 'user:offline', { userId, lastSeen: new Date() });
        }
      }
    }
    this.logger.log(`🔌 Client disconnected: ${client.id}`);
  }

  // ── Join/Leave match rooms ────────────────────────────────────────
  @SubscribeMessage('join_match')
  async handleJoinMatch(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { matchId: string },
  ): Promise<Ack> {
    try {
      const userId = client.data.userId;
      if (!userId) return { ok: false, error: 'Unauthorized' };
      await this.chatService.getParticipantMatch(data?.matchId, userId);
      client.join(`match:${data.matchId}`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  @SubscribeMessage('leave_match')
  async handleLeaveMatch(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { matchId: string },
  ) {
    if (data?.matchId) client.leave(`match:${data.matchId}`);
  }

  // ── Send Message ──────────────────────────────────────────────────
  @SubscribeMessage('send_message')
  async handleSendMessage(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody()
    data: {
      matchId: string;
      content: string;
      type?: MessageType;
      mediaUrl?: string;
      clientId?: string;
    },
  ): Promise<Ack> {
    try {
      const userId = client.data.userId;
      if (!userId) return { ok: false, error: 'Unauthorized' };

      const type = data?.type || MessageType.TEXT;
      const { message, recipientId } = await this.chatService.sendMessage({
        matchId: data?.matchId,
        senderId: userId,
        content: data?.content,
        type,
        mediaUrl: data?.mediaUrl,
      });

      const senderProfile = await this.profileModel
        .findOne({ userId: new Types.ObjectId(userId) })
        .select('name photos')
        .lean();

      const payload = {
        ...message.toObject(),
        senderProfile,
        clientId: typeof data.clientId === 'string' ? data.clientId.slice(0, 100) : undefined,
      };

      // Deliver to the match room (sender included) and the recipient's personal room,
      // so the recipient gets it even before opening the conversation.
      this.server.to(`match:${data.matchId}`).to(`user:${recipientId}`).emit('receive_message', payload);

      // ── Text moderation (fire-and-forget) ─────────────────────────
      if (type === MessageType.TEXT) {
        this.moderationService
          .flagMessage(userId, recipientId, data.matchId, message._id.toString(), message.content)
          .then(({ flagged, severity }) => {
            if (flagged && (severity === FlagSeverity.HIGH || severity === FlagSeverity.MEDIUM)) {
              this.server.to(`user:${recipientId}`).emit('message_flagged', {
                matchId: data.matchId,
                messageId: message._id,
                severity,
                prompt: 'Does this message bother you?',
              });
            }
          })
          .catch((err) => this.logger.warn(`Text moderation failed: ${err?.message}`));
      }

      // Push notification only when the recipient has no open socket
      if (!this.isUserOnline(recipientId)) {
        this.notificationService
          .sendMessageNotification(userId, data.matchId, message.content, type)
          .catch(() => {});
      }

      return { ok: true, message: payload };
    } catch (err) {
      this.logger.debug(`send_message refused: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  // ── Typing Indicator ──────────────────────────────────────────────
  @SubscribeMessage('typing')
  handleTyping(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { matchId: string; isTyping: boolean },
  ) {
    const userId = client.data.userId;
    // Only members who passed join_match can signal typing
    if (!userId || !data?.matchId || !client.rooms.has(`match:${data.matchId}`)) return;

    client.to(`match:${data.matchId}`).emit('typing', {
      matchId: data.matchId,
      userId,
      isTyping: !!data.isTyping,
    });
  }

  // ── Read Receipts ─────────────────────────────────────────────────
  @SubscribeMessage('read_receipt')
  async handleReadReceipt(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { matchId: string },
  ) {
    try {
      const userId = client.data.userId;
      if (!userId) return;

      const messageIds = await this.chatService.markAsRead(data?.matchId, userId);

      if (messageIds.length > 0) {
        client.to(`match:${data.matchId}`).emit('read_receipt', {
          matchId: data.matchId,
          messageIds,
          userId,
          readAt: new Date(),
        });
      }
    } catch (err) {
      this.logger.debug(`read_receipt refused: ${err.message}`);
    }
  }

  // ── Online Status Query (matches only) ────────────────────────────
  @SubscribeMessage('check_online')
  async handleCheckOnline(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { userIds: string[] },
  ) {
    const userId = client.data.userId;
    const requested = Array.isArray(data?.userIds) ? data.userIds.slice(0, 200).map(String) : [];
    if (!userId || requested.length === 0) return { event: 'online_statuses', data: {} };

    const matchedIds = new Set(await this.getMatchedUserIds(userId));
    const onlineStatuses = requested
      .filter((uid) => matchedIds.has(uid))
      .reduce((acc, uid) => {
        acc[uid] = this.onlineUsers.has(uid);
        return acc;
      }, {} as Record<string, boolean>);

    return { event: 'online_statuses', data: onlineStatuses };
  }

  // ── Helpers ───────────────────────────────────────────────────────
  emitToUser(userId: string, event: string, data: any) {
    this.server.to(`user:${userId}`).emit(event, data);
  }

  isUserOnline(userId: string): boolean {
    return this.onlineUsers.has(userId);
  }

  private rejectConnection(client: AuthSocket, code: string, message: string) {
    this.logger.warn(`❌ Rejected socket ${client.id}: ${code}`);
    client.emit('auth_error', { code, message });
    client.disconnect(true);
  }

  private async getMatchedUserIds(userId: string): Promise<string[]> {
    const uid = new Types.ObjectId(userId);
    const matches = await this.matchModel.find({ users: uid, isActive: true }).select('users').lean();
    return matches
      .map((m) => m.users.find((u) => u.toString() !== userId)?.toString())
      .filter(Boolean);
  }

  private async emitToMatches(userId: string, event: string, data: any) {
    try {
      const others = await this.getMatchedUserIds(userId);
      if (others.length) this.server.to(others.map((id) => `user:${id}`)).emit(event, data);
    } catch (err) {
      this.logger.warn(`Presence broadcast failed: ${err?.message}`);
    }
  }
}
