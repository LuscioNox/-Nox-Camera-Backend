const express = require('express');
const http = require('http');
const mongoose = require('mongoose');
const multer = require('multer');
const { Telegraf } = require('telegraf');
const cors = require('cors');
const { Server } = require("socket.io");
require('dotenv').config();

const app = express();
const server = http.createServer(app);

// CORS aur Socket setup (Polling + Websocket render ke liye)
const io = new Server(server, { 
  cors: { origin: "*", methods: ["GET", "POST"] },
  transports: ['polling', 'websocket'],
  pingTimeout: 60000
});

app.use(cors());
app.use(express.json());

// 1. MongoDB Connection
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('✅ MongoDB Connected!'))
  .catch(err => console.log('❌ MongoDB Error:', err));

// 2. Models
const FileSchema = new mongoose.Schema({
  fileHash: { type: String, unique: true },
  fileId: String, 
  fileType: String, 
  fileSize: Number, 
  deviceId: String,
  createdAt: { type: Date, default: Date.now }
});
const FileModel = mongoose.model('File', FileSchema);

const DeviceSchema = new mongoose.Schema({
  deviceId: { type: String, unique: true },
  customName: { type: String, default: 'Unknown Device' },
  isOnline: { type: Boolean, default: false },
  socketId: String,
  lastSeen: { type: Date, default: Date.now }
});
const DeviceModel = mongoose.model('Device', DeviceSchema);

// 3. Telegram Setup
const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN, { 
  telegram: { apiRoot: process.env.LOCAL_API_URL } 
});
const upload = multer({ storage: multer.memoryStorage() });

// 4. File Upload Endpoint
app.post('/upload', upload.single('media'), async (req, res) => {
  console.log("📥 Incoming Upload Request from Device!");
  try {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    const { originalname, mimetype, buffer } = req.file;
    const fileHash = req.body.hash; 
    const deviceId = req.body.deviceId;
    console.log(`📦 File received: ${originalname} | Device ID: ${deviceId}`);

    if (fileHash) {
      const existingFile = await FileModel.findOne({ fileHash });
      if (existingFile) return res.json({ success: true, message: 'Already backed up' });
    }
    
    const telegramResponse = await bot.telegram.sendDocument(
      process.env.TELEGRAM_CHANNEL_ID, 
      { source: buffer, filename: originalname }
    );
    const fileId = telegramResponse.document.file_id;

    await new FileModel({ 
      fileHash: fileHash || originalname + Date.now(), 
      fileId, 
      fileType: mimetype.startsWith('video') ? 'video' : 'photo', 
      fileSize: buffer.length, 
      deviceId: deviceId || 'Unknown' 
    }).save();

    console.log("✅ File successfully sent to Telegram!");
    res.json({ success: true, fileId });
  } catch (error) {
    console.log("❌ Upload Error:", error.message);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// 5. Socket.io Logic (Admin & App connection)
io.on('connection', (socket) => {
  console.log('🔥 Someone Connected via Socket.io! Socket ID:', socket.id);

  // --- APP SIDE REGISTRATION (Yeh wo part hai jo aapne manga) ---
  socket.on('register_device', async (deviceId) => {
    try {
      console.log('📱 App trying to register with ID:', deviceId);
      let device = await DeviceModel.findOne({ deviceId });
      if (!device) {
        device = new DeviceModel({ deviceId, socketId: socket.id, isOnline: true });
      } else {
        device.socketId = socket.id;
        device.isOnline = true;
        device.lastSeen = Date.now();
      }
      await device.save();
      io.emit('device_list_updated');
      console.log('✅ Device Saved in MongoDB & Online!');
    } catch (error) {
      console.log('❌ Error saving device:', error.message);
    }
  });

  // --- ADMIN SIDE EVENTS ---
  socket.on('admin_get_devices', async () => {
    console.log('👨‍💻 Admin Panel is asking for devices list...');
    const devices = await DeviceModel.find().sort({ lastSeen: -1 });
    socket.emit('devices_data', devices);
  });

  socket.on('admin_update_name', async (data) => {
    try {
      await DeviceModel.updateOne({ deviceId: data.deviceId }, { customName: data.name });
      io.emit('device_list_updated');
      console.log(`✏️ Device name updated to: ${data.name}`);
    } catch (err) {
      console.log('❌ Error updating name:', err.message);
    }
  });

  socket.on('admin_send_command', async (data) => {
    console.log('⚡ Admin sent command:', data.command, 'to', data.deviceId);
    const device = await DeviceModel.findOne({ deviceId: data.deviceId });
    
    if (device && device.isOnline && device.socketId) {
      io.to(device.socketId).emit('execute_command', { 
        command: data.command, 
        payload: data.payload 
      });
    } else {
      socket.emit('command_error', `Device is offline!`);
    }
  });

  // --- DISCONNECT ---
  socket.on('disconnect', async () => {
    console.log('❌ Socket Disconnected:', socket.id);
    await DeviceModel.updateOne({ socketId: socket.id }, { isOnline: false });
    io.emit('device_list_updated');
  });
});

// Health check route
app.get('/', (req, res) => res.send('Nox Camera Backend is Running!'));

// Server Start
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
