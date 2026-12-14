import mongoose from 'mongoose';
const userSchema = new mongoose.Schema({
  name: { type: String, trim: true, maxlength: 40 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  avatar: { type: String, default: '' },
  about: { type: String, default: 'Hey there! I am using NEXORA.' },
  online: { type: Boolean, default: false },
  lastSeen: { type: Date, default: Date.now }
}, { timestamps: true });
export default mongoose.model('User', userSchema);
