import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
import express from 'express'; import http from 'http'; import cors from 'cors'; import mongoose from 'mongoose'; import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import authRoutes from './routes/auth.js'; import chatRoutes from './routes/chats.js'; import callRoutes from './routes/calls.js'; import User from './models/User.js'; import Chat from './models/Chat.js'; import CallLog from './models/CallLog.js';
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });
dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) });
const app = express(); const server = http.createServer(app);
app.use(cors({ origin: process.env.CLIENT_URL || 'http://localhost:5173' })); app.use(express.json({ limit: '2mb' }));
const io = new Server(server, { cors: { origin: process.env.CLIENT_URL || 'http://localhost:5173', methods: ['GET', 'POST'] } }); app.set('io', io);
app.get('/api/health', (_, res) => res.json({ status: 'NEXORA API is running' })); app.use('/api/auth', authRoutes); app.use('/api/chats', chatRoutes); app.use('/api/calls', callRoutes);
async function canRelayCall(socket, chatId, to) {
  if (!mongoose.isValidObjectId(chatId) || !mongoose.isValidObjectId(to) || String(to) === String(socket.userId)) return false;
  const chat = await Chat.findOne({ _id: chatId, isGroup: false, participants: socket.userId }).select('participants');
  return Boolean(chat?.participants.some(participant => String(participant) === String(to)));
}
async function relayCall(socket, event, payload, outputEvent, extra = {}) {
  const { chatId, to, callId } = payload || {};
  try {
    if (!mongoose.isValidObjectId(callId) || !await canRelayCall(socket, chatId, to)) {
      socket.emit('call-error', { message: 'Calls are only available between members of a direct chat' });
      return;
    }
    const call = await CallLog.findOne({
      _id: callId,
      chat: chatId,
      $or: [{ caller: socket.userId, callee: to }, { caller: to, callee: socket.userId }]
    });
    if (!call) {
      socket.emit('call-error', { message: 'Call record not found' });
      return;
    }
    const isCaller = String(call.caller) === String(socket.userId);
    const isCallee = String(call.callee) === String(socket.userId);
    if (event === 'call-offer' && (!isCaller || call.status !== 'ringing' || payload.callType !== call.callType)) {
      socket.emit('call-error', { message: 'Call is no longer available' });
      return;
    }
    if (event === 'call-answer') {
      if (!isCallee || call.status !== 'ringing') {
        socket.emit('call-error', { message: 'Call is no longer available' });
        return;
      }
      call.status = 'answered';
      call.answeredAt = new Date();
      await call.save();
    }
    if (event === 'call-reject') {
      if (!isCallee || call.status !== 'ringing') {
        socket.emit('call-error', { message: 'Call is no longer available' });
        return;
      }
      call.status = 'declined';
      call.endedAt = new Date();
      await call.save();
    }
    if (event === 'call-end') {
      if (!['ringing', 'answered'].includes(call.status) || (payload.reason === 'missed' && (!isCaller || call.status !== 'ringing'))) {
        socket.emit('call-error', { message: 'Call is no longer available' });
        return;
      }
      call.status = call.status === 'answered' ? 'completed' : payload.reason === 'missed' ? 'missed' : 'cancelled';
      call.endedAt = new Date();
      call.durationSeconds = call.answeredAt ? Math.max(0, Math.floor((call.endedAt - call.answeredAt) / 1000)) : 0;
      await call.save();
    }
    if (event === 'ice-candidate' && !['ringing', 'answered'].includes(call.status)) return;
    const caller = event === 'call-offer' ? await User.findById(socket.userId).select('name').lean() : null;
    const callDetails = { ...extra };
    if (caller) callDetails.fromName = caller.name;
    if (event === 'call-end' && call.status === 'missed') callDetails.reason = 'missed';
    const signal = { from: socket.userId, chatId, callId: String(call._id), ...callDetails };
    io.to(`user:${to}`).emit(outputEvent, signal);
    if (['call-reject', 'call-end'].includes(event)) {
      const update = { chatId: String(call.chat), callId: String(call._id) };
      io.to(`user:${call.caller}`).emit('call-log-updated', update);
      io.to(`user:${call.callee}`).emit('call-log-updated', update);
    }
  } catch (error) {
    console.error(`Could not relay ${event}:`, error);
    socket.emit('call-error', { message: 'Could not connect the call' });
  }
}
const GROUP_CALL_LIMIT = 6;
async function findGroupCall(socket, payload) {
  const { chatId, callId } = payload || {};
  if (!mongoose.isValidObjectId(chatId) || !mongoose.isValidObjectId(callId)) return null;
  const chat = await Chat.findOne({ _id: chatId, isGroup: true, participants: socket.userId }).select('name participants');
  if (!chat) return null;
  const call = await CallLog.findOne({ _id: callId, chat: chat._id, groupCall: true, status: { $in: ['ringing', 'answered'] } });
  return call ? { chat, call } : null;
}
async function relayGroupSignal(socket, payload, outputEvent, extra) {
  try {
    const { to } = payload || {};
    const found = await findGroupCall(socket, payload);
    if (!found || !mongoose.isValidObjectId(to) || String(to) === String(socket.userId)) {
      socket.emit('call-error', { message: 'Group call is no longer available' });
      return;
    }
    const { chat, call } = found;
    const isActive = id => call.activeParticipants.some(participant => String(participant) === String(id));
    if (!isActive(socket.userId) || !isActive(to)) {
      socket.emit('call-error', { message: 'Both people must be in the group call' });
      return;
    }
    const sender = outputEvent === 'group-call-offer' ? await User.findById(socket.userId).select('name').lean() : null;
    io.to(`user:${to}`).emit(outputEvent, { from: socket.userId, fromName: sender?.name, chatId: String(chat._id), callId: String(call._id), ...extra });
  } catch (error) {
    console.error(`Could not relay ${outputEvent}:`, error);
    socket.emit('call-error', { message: 'Could not connect the group call' });
  }
}
io.use((socket, next) => { try { socket.userId = jwt.verify(socket.handshake.auth?.token, process.env.JWT_SECRET).id; next(); } catch { next(new Error('Unauthorized')); } });
io.on('connection', async socket => {
  await User.findByIdAndUpdate(socket.userId, { online: true }); socket.broadcast.emit('presence', { userId: socket.userId, online: true });
  socket.on('join-chat', id => socket.join(id));
  socket.on('typing', ({ chatId, isTyping }) => socket.to(chatId).emit('typing', { userId: socket.userId, isTyping }));
  socket.on('call-offer', payload => relayCall(socket, 'call-offer', payload, 'incoming-call', { offer: payload?.offer, callType: payload?.callType }));
  socket.on('call-answer', payload => relayCall(socket, 'call-answer', payload, 'call-answered', { answer: payload?.answer }));
  socket.on('ice-candidate', payload => relayCall(socket, 'ice-candidate', payload, 'ice-candidate', { candidate: payload?.candidate }));
  socket.on('call-end', payload => relayCall(socket, 'call-end', payload, 'call-ended'));
  socket.on('call-reject', payload => relayCall(socket, 'call-reject', payload, 'call-rejected'));
  socket.on('group-call-invite', async payload => {
    try {
      const found = await findGroupCall(socket, payload);
      if (!found || String(found.call.caller) !== String(socket.userId) || found.call.status !== 'ringing') {
        socket.emit('call-error', { message: 'Group call could not be started' });
        return;
      }
      const caller = await User.findById(socket.userId).select('name').lean();
      for (const participant of found.chat.participants) {
        if (String(participant) !== String(socket.userId)) {
          io.to(`user:${participant}`).emit('incoming-group-call', {
            from: socket.userId,
            fromName: caller?.name || 'Group member',
            chatId: String(found.chat._id),
            groupName: found.chat.name,
            callId: String(found.call._id),
            callType: found.call.callType
          });
        }
      }
    } catch (error) {
      console.error('Could not invite group call participants:', error);
      socket.emit('call-error', { message: 'Could not start the group call' });
    }
  });
  socket.on('group-call-decline', async payload => {
    try {
      const found = await findGroupCall(socket, payload);
      if (!found || found.call.status !== 'ringing') return;
      const caller = String(found.call.caller);
      if (caller === String(socket.userId)) return;
      const user = await User.findById(socket.userId).select('name').lean();
      io.to(`user:${caller}`).emit('group-call-declined', {
        chatId: String(found.chat._id),
        callId: String(found.call._id),
        participantName: user?.name || 'A group member'
      });
    } catch (error) {
      console.error('Could not decline group call:', error);
      socket.emit('call-error', { message: 'Could not decline the group call' });
    }
  });
  socket.on('group-call-join', async payload => {
    try {
      const found = await findGroupCall(socket, payload);
      if (!found) {
        socket.emit('call-error', { message: 'Group call is no longer available' });
        return;
      }
      let call = found.call;
      const alreadyActive = call.activeParticipants.some(participant => String(participant) === String(socket.userId));
      if (!alreadyActive) {
        call = await CallLog.findOneAndUpdate({
          _id: call._id,
          status: { $in: ['ringing', 'answered'] },
          activeParticipants: { $ne: socket.userId },
          $expr: { $lt: [{ $size: '$activeParticipants' }, GROUP_CALL_LIMIT] }
        }, {
          $addToSet: { participants: socket.userId, activeParticipants: socket.userId },
          $set: { status: 'answered' }
        }, { new: true });
        if (!call) {
          socket.emit('call-error', { message: 'This group call has reached its 6-person limit or has ended' });
          return;
        }
        if (!call.answeredAt) {
          call.answeredAt = new Date();
          await call.save();
        }
      }
      const otherIds = call.activeParticipants.filter(participant => String(participant) !== String(socket.userId));
      const peers = await User.find({ _id: { $in: otherIds } }).select('name avatar').lean();
      const participant = await User.findById(socket.userId).select('name avatar').lean();
      socket.emit('group-call-joined', { chatId: String(found.chat._id), callId: String(call._id), callType: call.callType, participants: peers });
      if (!alreadyActive) {
        for (const peer of peers) {
          io.to(`user:${peer._id}`).emit('group-call-participant-joined', {
            chatId: String(found.chat._id),
            callId: String(call._id),
            callType: call.callType,
            participant
          });
        }
      }
    } catch (error) {
      console.error('Could not join group call:', error);
      socket.emit('call-error', { message: 'Could not join the group call' });
    }
  });
  socket.on('group-call-offer', payload => relayGroupSignal(socket, payload, 'group-call-offer', { offer: payload?.offer }));
  socket.on('group-call-answer', payload => relayGroupSignal(socket, payload, 'group-call-answer', { answer: payload?.answer }));
  socket.on('group-call-candidate', payload => relayGroupSignal(socket, payload, 'group-call-candidate', { candidate: payload?.candidate }));
  socket.on('group-call-leave', async payload => {
    try {
      const found = await findGroupCall(socket, payload);
      if (!found) return;
      const call = await CallLog.findOneAndUpdate({
        _id: found.call._id,
        activeParticipants: socket.userId,
        status: { $in: ['ringing', 'answered'] }
      }, { $pull: { activeParticipants: socket.userId } }, { new: true });
      if (!call) return;
      const left = { chatId: String(call.chat), callId: String(call._id), participantId: String(socket.userId) };
      for (const participant of call.activeParticipants) io.to(`user:${participant}`).emit('group-call-participant-left', left);
      if (!call.activeParticipants.length) {
        call.status = call.answeredAt ? 'completed' : payload?.reason === 'missed' ? 'missed' : 'cancelled';
        call.endedAt = new Date();
        call.durationSeconds = call.answeredAt ? Math.max(0, Math.floor((call.endedAt - call.answeredAt) / 1000)) : 0;
        await call.save();
        const update = { chatId: String(call.chat), callId: String(call._id) };
        for (const participant of call.participants) {
          io.to(`user:${participant}`).emit('call-log-updated', update);
          io.to(`user:${participant}`).emit('group-call-ended', { ...update, status: call.status });
        }
      }
    } catch (error) {
      console.error('Could not leave group call:', error);
      socket.emit('call-error', { message: 'Could not end the group call cleanly' });
    }
  });
  socket.join(`user:${socket.userId}`);
  socket.on('disconnect', async () => { await User.findByIdAndUpdate(socket.userId, { online: false, lastSeen: new Date() }); socket.broadcast.emit('presence', { userId: socket.userId, online: false }); });
});
const port = process.env.PORT || 5000;
mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/nexora').then(() => server.listen(port, () => console.log(`NEXORA API running on ${port}`))).catch(err => { console.error('MongoDB connection failed:', err.message); process.exit(1); });
