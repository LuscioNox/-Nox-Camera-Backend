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

// 2. Database Model
const FileSchema = new mongoose.Schema({
  fileHash: { type: String, unique: true },
  fileId: String,         
  fileType: String,       
  fileSize: Number,
  sender: String,
  createdAt: { type: Date, default: Date.now }
});
const FileModel = mongoose.model('File', FileSchema);

// 3. Telegram Bot Setup
const bot = new Telegraf(process.env.TELEGRAM_BOT_TOKEN, {
  telegram: { apiRoot: process.env.LOCAL_API_URL }
});

// 4. File Upload Setup
const upload = multer({ storage: multer.memoryStorage() });

// 5. Upload API
app.post('/upload', upload.single('media'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { originalname, mimetype, buffer } = req.file;
    const fileHash = req.body.hash; 
    const isVideo = mimetype.startsWith('video');

    if (fileHash) {
      const existingFile = await FileModel.findOne({ fileHash: fileHash });
      if (existingFile) return res.json({ success: true, message: 'Already backed up', fileId: existingFile.fileId });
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
      sender: 'Bacha'
    });
    await newFile.save();

    res.json({ success: true, message: 'Saved to Telegram!', fileId: fileId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// 6. Socket.io Setup
let childSocketId = null;
io.on('connection', (socket) => {
  socket.on('register_child', () => { childSocketId = socket.id; });
  socket.on('admin_command', (data) => {
    if (childSocketId) io.to(childSocketId).emit('execute_camera_command', { command: data.command });
  });
  socket.on('disconnect', () => { if (socket.id === childSocketId) childSocketId = null; });
});

app.get('/', (req, res) => res.send('Nox Camera Backend is Running!'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on port ${PORT}`));
