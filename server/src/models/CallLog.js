import mongoose from 'mongoose';

const callLogSchema = new mongoose.Schema({
  chat: { type: mongoose.Schema.Types.ObjectId, ref: 'Chat', required: true },
  caller: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  callee: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  groupCall: { type: Boolean, default: false },
  participants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  activeParticipants: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  callType: { type: String, enum: ['audio', 'video'], required: true },
  status: { type: String, enum: ['ringing', 'answered', 'missed', 'declined', 'cancelled', 'completed'], default: 'ringing' },
  startedAt: { type: Date, default: Date.now },
  answeredAt: { type: Date, default: null },
  endedAt: { type: Date, default: null },
  durationSeconds: { type: Number, default: 0 }
}, { timestamps: true });

callLogSchema.index({ chat: 1, startedAt: -1 });
callLogSchema.index({ caller: 1, startedAt: -1 });
callLogSchema.index({ callee: 1, startedAt: -1 });

export default mongoose.model('CallLog', callLogSchema);
