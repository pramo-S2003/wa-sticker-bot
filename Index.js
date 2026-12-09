const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    downloadMediaMessage,
    fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const http = require('http');
const fs = require('fs');
const { exec } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

// 1. Cloud Hosting (Render/Koyeb) සඳහා Web Server එකක් run කිරීම
const PORT = process.env.PORT || 8000;
http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('WhatsApp Video Sticker Bot is Running!');
}).listen(PORT, () => console.log(`Server running on port ${PORT}`));

// 2. Video එක තත්පර 15ක Animated WebP + Audio බවට convert කරන function එක
function convertVideoToSticker(inputPath, webpPath, oggPath) {
    return new Promise((resolve, reject) => {
        // Video -> 512x512, 10 FPS Animated WebP (Max 15 sec)
        const webpCmd = `"${ffmpegPath}" -y -i "${inputPath}" -t 15 -vf "fps=10,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000" -vcodec libwebp -lossless 0 -compression_level 6 -q:v 45 -loop 0 -an "${webpPath}"`;
        
        // Audio -> Opus .ogg format (Max 15 sec)
        const oggCmd = `"${ffmpegPath}" -y -i "${inputPath}" -t 15 -vn -c:a libopus -b:a 32k -ac 1 "${oggPath}"`;

        exec(`${webpCmd} && ${oggCmd}`, (error) => {
            if (error) return reject(error);
            resolve();
        });
    });
}

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        auth: state,
        browser: ['Ubuntu', 'Chrome', '20.0.04']
    });

    // 3. Phone එකෙන්ම Link කරන්න Pairing Code එක ලබා ගැනීම
    if (!sock.authState.creds.registered) {
        const phoneNumber = process.env.PHONE_NUMBER;
        if (!phoneNumber) {
            console.log('ERROR: PHONE_NUMBER variable eka dala na!');
        } else {
            setTimeout(async () => {
                try {
                    const cleanNumber = phoneNumber.replace(/[^0-9]/g, '');
                    let code = await sock.requestPairingCode(cleanNumber);
                    code = code?.match(/.{1,4}/g)?.join('-') || code;
                    console.log('=========================================');
                    console.log('WHATSAPP PAIRING CODE:', code);
                    console.log('=========================================');
                } catch (err) {
                    console.error('Pairing Code Error:', err);
                }
            }, 5000);
        }
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startBot();
        } else if (connection === 'open') {
            console.log('Bot WhatsApp ekata sarthakawa connect una!');
        }
    });

    // 4. Video Message එකක් ආවම Sticker එක හදා යැවීම
    sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
            const msg = messages[0];
            if (!msg.message) return;

            const from = msg.key.remoteJid;
            const videoMsg = msg.message.videoMessage || msg.message?.ephemeralMessage?.message?.videoMessage;
            if (!videoMsg) return;

            const caption = (videoMsg.caption || '').trim().toLowerCase();
            // ".s" හෝ ".sticker" කියලා caption එකක් දාලා video එක එව්වොත් විතරක් run වේ
            if (caption !== '.s' && caption !== '.sticker') return;

            await sock.sendMessage(from, { text: '⏳ Sticker eka hadamin pawathi...' }, { quoted: msg });

            const buffer = await downloadMediaMessage(msg, 'buffer', {});
            const id = Date.now();
            const inputPath = `/tmp/in_${id}.mp4`;
            const webpPath = `/tmp/out_${id}.webp`;
            const oggPath = `/tmp/out_${id}.ogg`;

            fs.writeFileSync(inputPath, buffer);
            await convertVideoToSticker(inputPath, webpPath, oggPath);

            // Sticker එක යැවීම
            await sock.sendMessage(from, {
                sticker: fs.readFileSync(webpPath),
                sound: fs.readFileSync(oggPath)
            }, { quoted: msg });

            // Temp files delete කිරීම
            [inputPath, webpPath, oggPath].forEach(file => {
                if (fs.existsSync(file)) fs.unlinkSync(file);
            });

        } catch (err) {
            console.error('Sticker error:', err);
        }
    });
}

startBot();
