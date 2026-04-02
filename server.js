const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const OpenAI = require('openai');
const { EdgeTTS } = require('./edge-tts');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static('public'));

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const audioCache = new Map();
const MAX_CACHE_SIZE = 100;

let config = {
    llmUrl: '', llmKey: '', llmModel: 'gpt-4o-mini',
    ttsEngine: 'volcengine', // 默认切到火山引擎
    
    // 火山引擎配置
    volcAppid: '', volcToken: '',
    // 默认提供几个好听的字节音色 BV700_streaming(灿灿-女主), BV051_streaming(阳光青年-男主)
    volcVoiceNarrator: 'BV700_streaming', volcVoiceMale: 'BV051_streaming', volcVoiceFemale: 'BV001_streaming',
    
    // Azure 官方配置
    azureKey: '', azureRegion: 'eastasia',
    azureVoiceNarrator: 'zh-CN-YunxiNeural', azureVoiceMale: 'zh-CN-YunyangNeural', azureVoiceFemale: 'zh-CN-XiaoxiaoNeural',
    
    // Edge TTS 野生配置
    voiceNarrator: 'zh-CN-YunxiNeural', voiceMale: 'zh-CN-YunyangNeural', voiceFemale: 'zh-CN-XiaoxiaoNeural',
    
    // OpenAI TTS 配置
    openaiTtsUrl: 'https://api.openai.com/v1', openaiTtsKey: '', openaiTtsModel: 'tts-1',
    openaiVoiceNarrator: 'onyx', openaiVoiceMale: 'echo', openaiVoiceFemale: 'nova'
};

if (fs.existsSync(CONFIG_FILE)) {
    try { config = { ...config, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8')) }; } catch (e) {}
}

app.get('/api/config', (req, res) => res.json(config));
app.post('/api/config', (req, res) => {
    config = { ...config, ...req.body };
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
    audioCache.clear(); 
    res.json({ success: true, message: "配置已保存" });
});

// 🌋 全新：火山引擎 (字节跳动) TTS 生成逻辑
async function generateVolcAudioWithRetry(text, voice, maxRetries = 3) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const url = 'https://openspeech.bytedance.com/api/v1/tts';
            const reqBody = {
                app: { appid: config.volcAppid.trim(), token: config.volcToken.trim(), cluster: "volcano_tts" },
                user: { uid: "legado_user_" + crypto.randomBytes(4).toString('hex') },
                audio: { voice_type: voice, encoding: "mp3", speed_ratio: 1.0 },
                request: { reqid: crypto.randomUUID(), text: text, text_type: "plain", operation: "query" }
            };

            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer; ${config.volcToken.trim()}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(reqBody)
            });

            const resJson = await response.json();
            if (resJson.code !== 3000) {
                throw new Error(`API 返回错误: ${resJson.message} (Code: ${resJson.code})`);
            }
            // 火山引擎返回的是 Base64 编码的 MP3，需要解码
            return Buffer.from(resJson.data, 'base64');
        } catch (error) {
            console.error(`  ⚠️ [火山引擎 第 ${attempt} 次失败]: ${error.message}`);
            if (attempt === maxRetries) throw error;
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
    }
}

// (以下保留 Azure, Edge, OpenAI 原有函数，略过展开细节，保持原样合并)
function escapeSSML(text) { return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
async function generateAzureAudioWithRetry(text, voice, maxRetries = 3) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const url = `https://${config.azureRegion.trim()}.tts.speech.microsoft.com/cognitiveservices/v1`;
            const ssml = `<speak version='1.0' xml:lang='zh-CN'><voice xml:lang='zh-CN' name='${voice}'>${escapeSSML(text)}</voice></speak>`;
            const response = await fetch(url, { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': config.azureKey.trim(), 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3' }, body: ssml });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return Buffer.from(await response.arrayBuffer());
        } catch (error) { if (attempt === maxRetries) throw error; await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
}
async function generateEdgeAudioWithRetry(tts, text, maxRetries = 3) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try { return await tts.getAudioBuffer(text); } 
        catch (error) { if (attempt === maxRetries) throw error; await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
}
async function generateOpenAIAudioWithRetry(text, voice, maxRetries = 3) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            let apiUrl = config.openaiTtsUrl.trim();
            if (!apiUrl.endsWith('/audio/speech') && !apiUrl.endsWith('/tts')) apiUrl = apiUrl.replace(/\/$/, '') + '/audio/speech';
            const response = await fetch(apiUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.openaiTtsKey || 'sk-dummy'}` }, body: JSON.stringify({ model: config.openaiTtsModel || 'tts-1', input: text, voice: voice }) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return Buffer.from(await response.arrayBuffer());
        } catch (error) { if (attempt === maxRetries) throw error; await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
}

app.all('/api/legado', async (req, res) => {
    const text = req.query.text || req.body.text || req.body.speakText;
    if (!text) return res.status(400).send('Missing text');

    const textHash = crypto.createHash('md5').update(text + config.ttsEngine).digest('hex');
    if (audioCache.has(textHash)) return res.send(audioCache.get(textHash));

    let segments = [];
    if (config.llmKey && config.llmUrl) {
        try {
            const openai = new OpenAI({ baseURL: config.llmUrl, apiKey: config.llmKey });
            const completion = await openai.chat.completions.create({
                model: config.llmModel,
                messages: [{ role: 'user', content: `小说语音分配。拆分以下文本，判断是旁白(narrator)、男声(male)或女声(female)。\n严格返回JSON格式：{"segments":[{"text":"片段","role":"narrator/male/female"}]}\n文本：\n${text}` }],
                response_format: { type: 'json_object' }, temperature: 0.2
            });
            segments = JSON.parse(completion.choices[0].message.content).segments || [];
        } catch (e) { segments = [{ text, role: 'narrator' }]; }
    } else { segments = [{ text, role: 'narrator' }]; }

    if (segments.length === 0) segments = [{ text, role: 'narrator' }];

    try {
        const audioBufferArray = [];
        for (const seg of segments) {
            if (!seg.text.trim()) continue;
            let buffer;
            
            if (config.ttsEngine === 'volcengine') {
                let voiceName = config.volcVoiceNarrator;
                if (seg.role === 'male') voiceName = config.volcVoiceMale;
                if (seg.role === 'female') voiceName = config.volcVoiceFemale;
                console.log(` 🎵 [火山引擎] [${seg.role} -> ${voiceName}]...`);
                buffer = await generateVolcAudioWithRetry(seg.text, voiceName);
            } else if (config.ttsEngine === 'azure') {
                let voiceName = config.azureVoiceNarrator;
                if (seg.role === 'male') voiceName = config.azureVoiceMale;
                if (seg.role === 'female') voiceName = config.azureVoiceFemale;
                buffer = await generateAzureAudioWithRetry(seg.text, voiceName);
            } else if (config.ttsEngine === 'openai') {
                let voiceName = config.openaiVoiceNarrator;
                if (seg.role === 'male') voiceName = config.openaiVoiceMale;
                if (seg.role === 'female') voiceName = config.openaiVoiceFemale;
                buffer = await generateOpenAIAudioWithRetry(seg.text, voiceName);
            } else {
                let voiceName = config.voiceNarrator;
                if (seg.role === 'male') voiceName = config.voiceMale;
                if (seg.role === 'female') voiceName = config.voiceFemale;
                const tts = new EdgeTTS({ voice: voiceName });
                buffer = await generateEdgeAudioWithRetry(tts, seg.text);
            }
            audioBufferArray.push(buffer);
        }

        const finalAudio = Buffer.concat(audioBufferArray);
        audioCache.set(textHash, finalAudio);
        if (audioCache.size > MAX_CACHE_SIZE) audioCache.delete(audioCache.keys().next().value);

        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', finalAudio.length);
        res.send(finalAudio);
        console.log(`✅ 合成完毕, 传回数据 ${(finalAudio.length / 1024).toFixed(2)} KB`);
    } catch (error) { res.status(500).send('Error'); }
});

app.listen(3000, '0.0.0.0', () => console.log('🚀 TTS 服务已启动，端口 3000'));