import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  ParseFilePipe,
  MaxFileSizeValidator,
  FileTypeValidator,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ChatService } from './chat.service';
import { JwtAuthGuard } from '../../guards/jwt-auth.guard';
import { CurrentUser } from '../../decorators/public.decorator';

@Controller('messages')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Get(':matchId')
  async getMessages(
    @CurrentUser('_id') userId: string,
    @Param('matchId') matchId: string,
    @Query('page') page = 1,
    @Query('limit') limit = 50,
  ) {
    const result = await this.chatService.getMessages(matchId, userId, +page, +limit);
    return { success: true, data: result };
  }

  @Post(':matchId/image')
  @UseInterceptors(FileInterceptor('image'))
  async uploadImage(
    @CurrentUser('_id') userId: string,
    @Param('matchId') matchId: string,
    @UploadedFile(
      new ParseFilePipe({
        validators: [
          new MaxFileSizeValidator({ maxSize: 10 * 1024 * 1024 }),
          new FileTypeValidator({ fileType: /^image\/(jpe?g|png|webp|gif)$/ }),
        ],
      }),
    )
    file: Express.Multer.File,
  ) {
    const url = await this.chatService.uploadChatImage(matchId, userId, file);
    return { success: true, data: { url } };
  }

  @Delete(':messageId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteMessage(
    @CurrentUser('_id') userId: string,
    @Param('messageId') messageId: string,
  ) {
    await this.chatService.deleteMessage(messageId, userId);
  }
}
