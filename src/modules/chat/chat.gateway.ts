import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  MessageBody,
  ConnectedSocket,
  WsException,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { UseGuards, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ChatService, SendMessageDto } from './chat.service';
import { NotificationService } from '../notification/notification.service';
import { ModerationService } from '../moderation/moderation.service';
import { FlagSeverity } from '../moderation/schemas/text-flag.schema';
import { User, UserDocument } from '../user/schemas/user.schema';
import { Profile, ProfileDocument } from '../profile/schemas/profile.schema';
import { MessageType } from './schemas/message.schema';

interface AuthSocket extends Socket {
  data: {
    userId: string;
    user: any;
  };
}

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
  ) {}

  afterInit() {
    this.logger.log('💬 Chat WebSocket Gateway initialized');
  }

  // ── Connection lifecycle ──────────────────────────────────────────
  async handleConnection(client: AuthSocket) {
    try {
      const token =
        client.handshake.auth?.token ||
        client.handshake.headers?.authorization?.replace('Bearer ', '');

      if (!token) throw new Error('No token provided');

      const payload = this.jwtService.verify(token, {
        secret: this.configService.get<string>('JWT_SECRET'),
      });

      client.data.userId = payload.sub;
      client.data.user = payload;

      // Track online
      if (!this.onlineUsers.has(payload.sub)) {
        this.onlineUsers.set(payload.sub, new Set());
      }
      this.onlineUsers.get(payload.sub).add(client.id);

      // Join personal room for direct delivery
      client.join(`user:${payload.sub}`);

      // Update last active
      await this.userModel.findByIdAndUpdate(payload.sub, {}).catch(() => {});
      await this.profileModel
        .findOneAndUpdate({ userId: payload.sub }, { lastActive: new Date() })
        .catch(() => {});

      this.logger.log(`✅ Client connected: ${client.id} (user: ${payload.sub})`);

      // Broadcast online status to matches
      client.broadcast.emit('user:online', { userId: payload.sub });
    } catch (err) {
      this.logger.warn(`❌ Unauthorized connection attempt: ${err.message}`);
      client.emit('error', { message: 'Authentication failed' });
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: AuthSocket) {
    const userId = client.data?.userId;
    if (userId) {
      const sockets = this.onlineUsers.get(userId);
      if (sockets) {
        sockets.delete(client.id);
        if (sockets.size === 0) {
          this.onlineUsers.delete(userId);
          client.broadcast.emit('user:offline', {
            userId,
            lastSeen: new Date(),
          });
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
  ) {
    client.join(`match:${data.matchId}`);
    this.logger.debug(`User ${client.data.userId} joined match room: ${data.matchId}`);
    return { event: 'joined', matchId: data.matchId };
  }

  @SubscribeMessage('leave_match')
  async handleLeaveMatch(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { matchId: string },
  ) {
    client.leave(`match:${data.matchId}`);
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
    },
  ) {
    try {
      const userId = client.data.userId;
      if (!userId) throw new WsException('Unauthorized');

      const dto: SendMessageDto = {
        matchId: data.matchId,
        senderId: userId,
        content: data.content,
        type: data.type || MessageType.TEXT,
        mediaUrl: data.mediaUrl,
      };

      const message = await this.chatService.sendMessage(dto);

      // Get sender profile for enriched payload
      const senderProfile = await this.profileModel
        .findOne({ userId })
        .select('name photos')
        .lean();

      const payload = {
        ...message.toObject(),
        senderProfile,
      };

      // Broadcast to all in the match room (including sender)
      this.server.to(`match:${data.matchId}`).emit('receive_message', payload);

      // ── Text Moderation ────────────────────────────────────────────
      // Only check TEXT messages, not images/GIFs
      if ((data.type || MessageType.TEXT) === MessageType.TEXT && data.content?.trim()) {
        // Determine recipient from match room members (fire-and-forget)
        this.moderationService
          .flagMessage(userId, '', data.matchId, message._id.toString(), data.content)
          .then(({ flagged, severity }) => {
            // Only notify recipient on MEDIUM+ severity
            if (flagged && (severity === FlagSeverity.HIGH || severity === FlagSeverity.MEDIUM)) {
              // Emit "does this bother you?" to everyone in the match room except sender
              client.to(`match:${data.matchId}`).emit('message_flagged', {
                matchId: data.matchId,
                messageId: message._id,
                severity,
                prompt: 'Does this message bother you?',
              });
            }
          })
          .catch(() => {});
      }

      // Push notification to offline users in match
      this.notificationService
        .sendMessageNotification(userId, data.matchId, data.content, data.type)
        .catch(() => {});

      return { event: 'message_sent', messageId: message._id };
    } catch (err) {
      this.logger.error('send_message error:', err);
      client.emit('error', { message: err.message });
    }
  }

  // ── Typing Indicator ──────────────────────────────────────────────
  @SubscribeMessage('typing')
  handleTyping(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { matchId: string; isTyping: boolean },
  ) {
    const userId = client.data.userId;
    if (!userId) return;

    // Broadcast to others in the match room (not the sender)
    client.to(`match:${data.matchId}`).emit('typing', {
      matchId: data.matchId,
      userId,
      isTyping: data.isTyping,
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

      const messageIds = await this.chatService.markAsRead(data.matchId, userId);

      if (messageIds.length > 0) {
        // Notify other party their messages were read
        client.to(`match:${data.matchId}`).emit('read_receipt', {
          matchId: data.matchId,
          messageIds,
          userId,
          readAt: new Date(),
        });
      }
    } catch (err) {
      this.logger.error('read_receipt error:', err);
    }
  }

  // ── Online Status Query ───────────────────────────────────────────
  @SubscribeMessage('check_online')
  handleCheckOnline(
    @ConnectedSocket() client: AuthSocket,
    @MessageBody() data: { userIds: string[] },
  ) {
    const onlineStatuses = data.userIds.reduce((acc, uid) => {
      acc[uid] = this.onlineUsers.has(uid);
      return acc;
    }, {} as Record<string, boolean>);

    return { event: 'online_statuses', data: onlineStatuses };
  }

  // ── Helper: emit to specific user ────────────────────────────────
  emitToUser(userId: string, event: string, data: any) {
    this.server.to(`user:${userId}`).emit(event, data);
  }

  isUserOnline(userId: string): boolean {
    return this.onlineUsers.has(userId);
  }
}
