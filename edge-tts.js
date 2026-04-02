const WebSocket = require('ws');
const crypto = require('crypto');

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const CHROMIUM_FULL_VERSION = "131.0.2903.86"; 
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];

function generateSecMsGecToken() {
    const ticksPerMillisecond = 10000n;
    const epochDifference = 11644473600000n;
    const date = new Date();
    const millisecondsSinceEpoch = BigInt(date.getTime());
    const fileTime = (millisecondsSinceEpoch + epochDifference) * ticksPerMillisecond;
    // 补齐 5分钟(300秒) 的时间戳舍入
    const roundedTicks = fileTime - (fileTime % 3000000000n);
    const hash = crypto.createHash('sha256');
    hash.update(`${roundedTicks}${TRUSTED_CLIENT_TOKEN}`);
    return hash.digest('hex').toUpperCase();
}

function escapeSSML(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

class EdgeTTS {
    constructor({ voice = 'zh-CN-XiaoxiaoNeural', rate = '+0%', pitch = '+0Hz', volume = '+0%' } = {}) {
        this.voice = voice;
        this.rate = rate;
        this.pitch = pitch;
        this.volume = volume;
    }

    async getAudioBuffer(text) {
        return new Promise((resolve, reject) => {
            const wsUrl = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${generateSecMsGecToken()}&Sec-MS-GEC-Version=1-${CHROMIUM_FULL_VERSION}`;

            const ws = new WebSocket(wsUrl, {
                family: 4, // 强制走 IPv4，避开 Docker IPv6 网络黑洞导致 ECONNRESET
                headers: {
                    "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_FULL_VERSION}`,
                    "Origin": "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
                    "Accept-Encoding": "gzip, deflate, br",
                    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8,en-GB;q=0.7,en-US;q=0.6"
                }
            });

            let audioChunks = [];

            ws.on('open', () => {
                ws.send(`Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`);
                
                const requestId = crypto.randomBytes(16).toString('hex');
                const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN"><voice name="${this.voice}"><prosody rate="${this.rate}" pitch="${this.pitch}" volume="${this.volume}">${escapeSSML(text)}</prosody></voice></speak>`;
                
                ws.send(`X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nPath:ssml\r\n\r\n${ssml}`);
            });

            ws.on('message', (data, isBinary) => {
                if (isBinary) {
                    const headerEnd = data.indexOf('\r\n\r\n');
                    if (headerEnd !== -1) {
                        audioChunks.push(data.subarray(headerEnd + 4));
                    }
                } else {
                    const message = data.toString();
                    if (message.includes('Path:turn.end')) {
                        ws.close();
                        resolve(Buffer.concat(audioChunks));
                    }
                }
            });

            ws.on('error', (err) => {
                reject(err);
            });
            
            ws.on('unexpected-response', (request, response) => {
                reject(new Error(`Unexpected server response: ${response.statusCode}`));
            });
        });
    }
}

module.exports = { EdgeTTS };