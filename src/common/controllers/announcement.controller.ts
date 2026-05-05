import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { clients } from '../../matatu/websocket/state';
import { sendToClient } from '../../matatu/websocket/wsUtil';
import { WebSocketMessageType } from '../../common/types/messageTypes';

export const createAnnouncement = async (req: Request, res: Response) => {
  try {
    const { message, status = 'active', duration = 0, isDismissable = false, expiresAt } = req.body;
    
    if (!message) {
      return res.status(400).json({ success: false, error: 'Message is required' });
    }

    // req.db is dynamically injected by setGameContext in server.ts
    const { Announcement, User } = req.db;
    
    if (!Announcement) {
      return res.status(500).json({ success: false, error: 'Announcement model not available in database context' });
    }

    const newAnnouncement = await Announcement.create({
      message,
      status,
      duration,
      isDismissable,
      expiresAt
    });

    // 🔥 LIVE BROADCAST: Directly iterate over WS clients and send the payload
    if (status === 'active') {
      console.log(`[BROADCAST] 📢 Broadcasting new live announcement: "${message}"`);

      const messagePayload = {
        type: 'PUBLIC_ANNOUNCEMENTS' as any,
        data: [{
          id: newAnnouncement._id.toString(),
          text: newAnnouncement.message,
          duration: newAnnouncement.duration,
          isDismissable: newAnnouncement.isDismissable
        }],
      };

      const onlineUserIds: string[] = [];

      for (const [_id, client] of clients.entries()) {
        if (client.isAI) continue;

        // WebSocket.OPEN is 1
        if (client.ws?.readyState === 1) { 
          try {
            sendToClient({ ws: client.ws, message: messagePayload });
            onlineUserIds.push(_id); // Track who successfully received it live
          } catch (error) {
            console.error(`❌ Failed to live-broadcast announcement to ${_id}`, error);
          }
        }
      }

      // 🔥 INSTANT DB UPDATE: Ensure these live users don't see it again on refresh
      if (onlineUserIds.length > 0) {
        try {
          const userObjIds = onlineUserIds.map(id => new mongoose.Types.ObjectId(id));
          
          // 1. Add Users to Announcement's viewedBy array
          Announcement.updateOne(
            { _id: newAnnouncement._id },
            { $addToSet: { viewedBy: { $each: userObjIds } } }
          ).exec().catch(() => {});

          // 2. Add Announcement to User's viewedAnnouncements array
          if (User) {
            User.updateMany(
              { _id: { $in: userObjIds } },
              { $addToSet: { viewedAnnouncements: newAnnouncement._id.toString() } },
              { strict: false }
            ).exec().catch(() => {});
          }
          
          console.log(`[BROADCAST] 📢 Updated DB viewed logs for ${onlineUserIds.length} live users.`);
        } catch (err) {
          console.error('❌ Failed to process DB viewed records for live broadcast:', err);
        }
      }
    }

    return res.status(201).json({ success: true, announcement: newAnnouncement });
  } catch (error: any) {
    console.error('❌ Error creating announcement:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
};