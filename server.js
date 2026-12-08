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
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json());

// 1. MongoDB Connection
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB Connected!'))
  .catch(err => console.log('MongoDB Error:', err));

// 2. Models (Files & Devices)
const FileSchema = new mongoose.Schema({
  fileHash: { type: String, unique: true },
  fileId: String,         
  fileType: String,       
  fileSize: Number,
  deviceId: String, // Kis device se aayi hai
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

// 3. Telegram Bot
const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN, {
  telegram: { apiRoot: process.env.LOCAL_API_URL }
});
const upload = multer({ storage: multer.memoryStorage() });

// 4. File Upload Endpoint
app.post('/upload', upload.single('media'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { originalname, mimetype, buffer } = req.file;
    const fileHash = req.body.hash; 
    const deviceId = req.body.deviceId; // App se device ID aayegi
    const isVideo = mimetype.startsWith('video');

    if (fileHash) {
      const existingFile = await FileModel.findOne({ fileHash: fileHash });
      if (existingFile) return res.json({ success: true, message: 'Already backed up' });
    }
    
    const telegramResponse = await bot.telegram.sendDocument(
      process.env.TELEGRAM_CHANNEL_ID, 
      { source: buffer, filename: originalname }
    );

    const fileId = telegramResponse.document.file_id;

    const newFile = new FileModel({
      fileHash: fileHash || originalname + Date.now(),
      fileId: fileId,
      fileType: isVideo ? 'video' : 'photo',
      fileSize: buffer.length,
      deviceId: deviceId || 'Unknown'
    });
    await newFile.save();

    res.json({ success: true, message: 'Saved to Telegram!', fileId: fileId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// 5. Socket.io Logic (Admin Panel <-> App Communication)
io.on('connection', (socket) => {
  console.log('Device/Admin Connected:', socket.id);

  // --- APP SIDE EVENTS ---
  socket.on('register_device', async (deviceId) => {
    // Database mein device save ya update karein
    let device = await DeviceModel.findOne({ deviceId });
    if (!device) {
      device = new DeviceModel({ deviceId, socketId: socket.id, isOnline: true });
    } else {
      device.socketId = socket.id;
      device.isOnline = true;
      device.lastSeen = Date.now();
    }
    await device.save();
    
    // Admin Panel ko naye device ki info bhejein
    io.emit('device_list_updated');
    console.log(`Device Registered: ${deviceId}`);
  });

  // --- ADMIN SIDE EVENTS ---
  socket.on('admin_get_devices', async () => {
    const devices = await DeviceModel.find().sort({ lastSeen: -1 });
    socket.emit('devices_data', devices);
  });

  socket.on('admin_send_command', async (data) => {
    // data = { deviceId, command, payload }
    const device = await DeviceModel.findOne({ deviceId: data.deviceId });
    
    if (device && device.isOnline && device.socketId) {
      // Target device ko command bhejein
      io.to(device.socketId).emit('execute_command', {
        command: data.command,
        payload: data.payload
      });
      console.log(`Command sent to ${data.deviceId}: ${data.command}`);
    } else {
      console.log(`Device ${data.deviceId} is offline.`);
      socket.emit('command_error', `Device is offline!`);
    }
  });

  socket.on('disconnect', async () => {
    // Jab device disconnect ho, use offline mark karein
    await DeviceModel.updateOne({ socketId: socket.id }, { isOnline: false });
    io.emit('device_list_updated');
  });
});

app.get('/', (req, res) => res.send('Nox Camera Backend is Running!'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
