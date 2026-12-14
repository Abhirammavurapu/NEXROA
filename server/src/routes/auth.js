import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import { randomInt } from 'node:crypto';
import User from '../models/User.js';
import OTP from '../models/OTP.js';
import auth from '../middleware/auth.js';
import { cloudinaryConfigured, parseImageUpload, uploadImage } from '../utils/media.js';
const router = Router();

router.post('/send-otp', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ message: 'Enter a valid email address' });
    const emailSettings = [process.env.EMAIL_HOST, process.env.EMAIL_USER, process.env.EMAIL_PASS];
    const hasEmailSettings = emailSettings.some(Boolean);
    const canSendEmail = emailSettings.every(Boolean);
    if (hasEmailSettings && !canSendEmail) return res.status(503).json({ message: 'Email service configuration is incomplete' });
    if (!canSendEmail) return res.status(503).json({ message: 'Email service is not configured. Add SMTP settings to server/.env.' });

    const port = Number(process.env.EMAIL_PORT || 587);
    if (canSendEmail && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      return res.status(503).json({ message: 'Email service configuration has an invalid port' });
    }
    const recent = await OTP.findOne({ email, createdAt: { $gt: new Date(Date.now() - 60_000) } });
    if (recent) return res.status(429).json({ message: 'Please wait one minute before requesting another code' });
    const code = String(randomInt(100000, 1000000));
    await OTP.deleteMany({ email });
    const otp = await OTP.create({ email, codeHash: await bcrypt.hash(code, 10), expiresAt: new Date(Date.now() + 5 * 60_000) });
    if (canSendEmail) {
      try {
        const secure = process.env.EMAIL_SECURE
          ? process.env.EMAIL_SECURE.toLowerCase() === 'true'
          : port === 465;
        const transporter = nodemailer.createTransport({ host: process.env.EMAIL_HOST, port, secure, auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS } });
        await transporter.sendMail({ from: process.env.EMAIL_FROM || process.env.EMAIL_USER, to: email, subject: 'Your NEXORA verification code', text: `Your NEXORA code is ${code}. It expires in 5 minutes.` });
      } catch (error) {
        await OTP.deleteOne({ _id: otp._id });
        throw error;
      }
      return res.json({ message: 'Verification code sent to your email' });
    }
  } catch (error) {
    console.error(error);
    if (error.code === 'EAUTH' || error.responseCode === 535) {
      return res.status(502).json({ message: 'Email login was rejected. Check EMAIL_USER and use a valid Gmail App Password for EMAIL_PASS.' });
    }
    res.status(500).json({ message: 'Could not send verification code. Check the SMTP settings and server logs.' });
  }
});

router.post('/verify-otp', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const code = String(req.body.code || '').trim();
    const record = await OTP.findOne({ email });
    if (!record || record.expiresAt < new Date() || !(await bcrypt.compare(code, record.codeHash))) return res.status(400).json({ message: 'Invalid or expired verification code' });
    await OTP.deleteMany({ email });
    const user = await User.findOne({ email });
    if (!user) {
      const signupToken = jwt.sign({ email, purpose: 'signup' }, process.env.JWT_SECRET, { expiresIn: '10m' });
      return res.json({ requiresAccountCreation: true, signupToken });
    }
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user });
  } catch (error) { console.error(error); res.status(500).json({ message: 'Verification failed' }); }
});
router.post('/create-account', async (req, res) => {
  try {
    const signupToken = String(req.body.signupToken || '');
    const name = String(req.body.name || '').trim();
    if (!name || name.length > 40) return res.status(400).json({ message: 'Enter a name between 1 and 40 characters' });

    let payload;
    try {
      payload = jwt.verify(signupToken, process.env.JWT_SECRET);
    } catch {
      return res.status(401).json({ message: 'Account setup expired. Request a new email code.' });
    }
    if (payload.purpose !== 'signup' || typeof payload.email !== 'string') {
      return res.status(401).json({ message: 'Invalid account setup token' });
    }

    const email = payload.email.trim().toLowerCase();
    if (await User.findOne({ email })) return res.status(409).json({ message: 'An account already exists. Request a new email code to sign in.' });
    const user = await User.create({ email, name });
    const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user });
  } catch (error) { console.error(error); res.status(500).json({ message: 'Could not create account' }); }
});
router.get('/me', auth, async (req, res) => { const user = await User.findById(req.userId); if (!user) return res.status(404).json({ message: 'User not found' }); res.json(user); });
router.post('/avatar', auth, parseImageUpload, async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Choose a profile picture to upload' });
  if (!cloudinaryConfigured()) return res.status(503).json({ message: 'Profile photo storage is not configured' });
  try {
    const avatar = await uploadImage(req.file.buffer, 'nexora/profile-photos');
    const user = await User.findByIdAndUpdate(req.userId, { avatar }, { new: true, runValidators: true });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    console.error(error);
    res.status(502).json({ message: 'Could not upload profile picture' });
  }
});
router.patch('/profile', auth, async (req, res) => {
  const updates = {}; for (const key of ['name', 'about', 'avatar']) if (typeof req.body[key] === 'string') updates[key] = req.body[key].slice(0, key === 'about' ? 140 : 500);
  const user = await User.findByIdAndUpdate(req.userId, updates, { new: true, runValidators: true }); res.json(user);
});
export default router;
