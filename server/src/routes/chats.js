import { Router } from 'express';
import mongoose from 'mongoose';
import auth from '../middleware/auth.js';
import User from '../models/User.js';
import Chat from '../models/Chat.js';
import Message from '../models/Message.js';
import CallLog from '../models/CallLog.js';
import { cloudinaryConfigured, parseImageUpload, uploadImage } from '../utils/media.js';
const router = Router(); router.use(auth);
function notifyOtherParticipants(io, chat, senderId, message) {
  for (const participant of chat.participants) {
    if (String(participant) !== String(senderId)) {
      io.to(`user:${participant}`).emit('incoming-message', { chatId: String(chat._id), message });
    }
  }
}
router.get('/users', async (req, res) => {
  const users = await User.find({ _id: { $ne: req.userId } }).select('name email avatar about online lastSeen').limit(100);
  res.json(users);
});
router.get('/', async (req, res) => {
  const chats = await Chat.find({ participants: req.userId }).populate('participants', 'name email avatar online lastSeen').populate({ path: 'lastMessage', populate: { path: 'sender', select: 'name' } }).sort({ updatedAt: -1 });
  res.json(chats);
});
router.post('/direct/:userId', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.userId)) return res.status(400).json({ message: 'Invalid user' });
  let chat = await Chat.findOne({ isGroup: false, participants: { $all: [req.userId, req.params.userId], $size: 2 } });
  if (!chat) chat = await Chat.create({ participants: [req.userId, req.params.userId] });
  chat = await chat.populate('participants', 'name email avatar online lastSeen'); res.json(chat);
});
router.post('/group', async (req, res) => {
  const ids = [...new Set([req.userId, ...(req.body.participants || [])].map(String))];
  if (ids.length < 3 || !req.body.name?.trim()) return res.status(400).json({ message: 'A group needs a name and at least two other members' });
  const chat = await Chat.create({ name: req.body.name.trim().slice(0, 50), isGroup: true, participants: ids, admins: [req.userId] });
  res.status(201).json(await chat.populate('participants', 'name email avatar online'));
});
router.post('/:chatId/calls', async (req, res) => {
  const { calleeId, callType } = req.body || {};
  if (!mongoose.isValidObjectId(req.params.chatId) || !['audio', 'video'].includes(callType)) {
    return res.status(400).json({ message: 'Invalid call details' });
  }
  const memberChat = await Chat.findOne({ _id: req.params.chatId, participants: req.userId });
  if (!memberChat) return res.status(404).json({ message: 'Chat not found' });
  if (memberChat.isGroup) {
    const activeCall = await CallLog.findOne({ chat: memberChat._id, groupCall: true, status: { $in: ['ringing', 'answered'] } });
    if (activeCall) return res.status(409).json({ message: 'A call is already in progress in this group' });
    const call = await CallLog.create({
      chat: memberChat._id,
      caller: req.userId,
      groupCall: true,
      participants: memberChat.participants,
      activeParticipants: [req.userId],
      callType
    });
    return res.status(201).json({ callId: String(call._id), groupCall: true });
  }
  if (!mongoose.isValidObjectId(calleeId)) return res.status(400).json({ message: 'Invalid callee' });
  if (String(calleeId) === String(req.userId)) return res.status(400).json({ message: 'You cannot call yourself' });
  if (!memberChat.participants.some(participant => String(participant) === String(calleeId))) {
    return res.status(404).json({ message: 'Direct chat not found' });
  }
  const activeCall = await CallLog.findOne({ chat: memberChat._id, status: { $in: ['ringing', 'answered'] } });
  if (activeCall) return res.status(409).json({ message: 'A call is already in progress in this chat' });
  const call = await CallLog.create({ chat: memberChat._id, caller: req.userId, callee: calleeId, callType });
  res.status(201).json({ callId: String(call._id) });
});
router.get('/:chatId/messages', async (req, res) => {
  const chat = await Chat.findOne({ _id: req.params.chatId, participants: req.userId });
  if (!chat) return res.status(404).json({ message: 'Chat not found' });
  const [messages, calls] = await Promise.all([
    Message.find({ chat: chat._id }).populate('sender', 'name avatar').sort({ createdAt: 1 }).limit(300),
    CallLog.find({ chat: chat._id, status: { $in: ['missed', 'declined', 'cancelled', 'completed'] } }).populate('caller', 'name avatar').populate('callee', 'name avatar').populate('participants', 'name avatar').populate('chat', 'name isGroup').sort({ startedAt: -1 }).limit(100)
  ]);
  const callEvents = calls.map(call => ({
    _id: `call-${call._id}`,
    chat: call.chat,
    kind: 'call',
    caller: call.caller,
    callee: call.callee,
    participants: call.participants,
    groupCall: call.groupCall,
    callType: call.callType,
    callStatus: call.status,
    durationSeconds: call.durationSeconds,
    createdAt: call.endedAt || call.startedAt
  }));
  res.json([...messages, ...callEvents].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)));
});
router.post('/:chatId/messages', async (req, res) => {
  const chat = await Chat.findOne({ _id: req.params.chatId, participants: req.userId });
  if (!chat) return res.status(404).json({ message: 'Chat not found' });
  const text = String(req.body.text || '').trim();
  if (!text) return res.status(400).json({ message: 'Message cannot be empty' });
  let message = await Message.create({ chat: chat._id, sender: req.userId, text });
  chat.lastMessage = message._id; chat.updatedAt = new Date(); await chat.save();
  message = await message.populate('sender', 'name avatar');
  const io = req.app.get('io');
  io.to(req.params.chatId).emit('new-message', message);
  notifyOtherParticipants(io, chat, req.userId, message);
  res.status(201).json(message);
});
router.post('/:chatId/images', parseImageUpload, async (req, res) => {
  try {
    const chat = await Chat.findOne({ _id: req.params.chatId, participants: req.userId });
    if (!chat) return res.status(404).json({ message: 'Chat not found' });
    if (!req.file) return res.status(400).json({ message: 'Choose an image to send' });
    if (!cloudinaryConfigured()) return res.status(503).json({ message: 'Image storage is not configured' });
    const mediaUrl = await uploadImage(req.file.buffer, 'nexora/chat-images');
    let message = await Message.create({ chat: chat._id, sender: req.userId, mediaUrl, mediaType: 'image' });
    chat.lastMessage = message._id; chat.updatedAt = new Date(); await chat.save();
    message = await message.populate('sender', 'name avatar');
    const io = req.app.get('io');
    io.to(req.params.chatId).emit('new-message', message);
    notifyOtherParticipants(io, chat, req.userId, message);
    res.status(201).json(message);
  } catch (error) {
    console.error(error);
    res.status(502).json({ message: 'Could not send image' });
  }
});
router.post('/:chatId/read', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.chatId)) return res.status(400).json({ message: 'Invalid chat' });
  const chat = await Chat.findOne({ _id: req.params.chatId, participants: req.userId }).select('_id');
  if (!chat) return res.status(404).json({ message: 'Chat not found' });
  await Message.updateMany({ chat: req.params.chatId, sender: { $ne: req.userId }, readBy: { $ne: req.userId } }, { $addToSet: { readBy: req.userId } });
  req.app.get('io').to(req.params.chatId).emit('messages-read', { chatId: req.params.chatId, userId: req.userId }); res.json({ ok: true });
});
export default router;
