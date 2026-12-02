# Audio-Book-Generator — 拖入技术书 PDF，回来按章取到离线音频

60 秒内能核对的结果是：一本带文字层的技术书 PDF 被按章节标题切开并排进后台队列，接上你自己的本地朗读服务后，离开倒杯咖啡就能按章取到离线 WAV，不必再分段复制、逐段导出、手动改文件名。

## 90 秒快速体验

需要 Node.js 22 或更新版本。下面这组命令克隆本仓、安装锁定依赖、跑完不依赖朗读服务的测试，并在本机打开页面。`npm test` 不会生成 WAV。

```bash
git clone --depth 1 https://github.com/magele758/audio-book-generator
cd audio-book-generator
npm ci
npm test
npm start
```

浏览器打开 http://127.0.0.1:4173/ 。服务默认只听 `127.0.0.1`，书库目录默认是仓库里的 `data/`。要真正写出 WAV，需要你已经在跑的本地朗读服务（示例地址见 `config/tts.example.json` 的 `http://127.0.0.1:7860`），或设置 `INDEX_TTS_URL`。

## 诚实对比（/vs）

| 维度 | 本项目 | 常见替代方案 / 旧工作流 |
| --- | --- | --- |
| 一整本技术书怎么变成音频 | 拖入带文字层的 PDF，按章切开并排队，分段写成离线 WAV | 按章节手动复制文本，分段导出十几个零散音频，再手动改文件名 |
| 只改一句话再重读 | 要重切该段并重新合成 | 复制这一句再导出一次，改一句时旧工作流仍然更合适 |
| 已出版、要上架发行的有声书 | 只做本机按章合成，没有配音审核和发行渠道 | 商业有声书平台的审听、上架和分成仍然更合适 |
| 手头没有本地朗读服务 | 页面和章节切分可以先跑，WAV 出不来 | 打开就能出声的在线朗读网站，这一步仍然更合适 |

## 不适用边界（When Not to Use）

- 不适合扫描版或抽不出文字层的 PDF：抽不出正文就切不出章节，也写不出 WAV。
- 不适合要求影院级多角色配音、而你的本地朗读服务本身做不到的人。音色上限由那台服务决定。
- 不适合多人同时使用，或要放到公网当托管服务。默认只听本机回环地址。
- 不适合要出视频、字幕或背景音乐的人。产物是分段 WAV，不是成片。
- Limitations / When not to use：界面按章节标题展示；磁盘上的文件是 `data/audio/<bookId>/<chapterId>/<segmentId>.wav`，不是按章节标题自动改好的出版级文件名。仓库根目录目前没有 LICENSE 文件。

## 实机演示与验证

仓库里没有界面截图或 GIF。可复现的 60 秒体验是：`npm test`（即 `node --test test/*.test.js`）在不连接朗读服务的情况下，用仓库自带夹具核对技术书式文本能被切成章节。通过后再 `npm start`，向 http://127.0.0.1:4173/ 拖入你自己的带文字层 PDF，确认章节出现在队列里。整本 WAV 要等本地朗读服务逐段返回，不在这 60 秒里。需要更完整的回归时再跑 `npm run test:regression` 或 `npm run ci`。

桥接尖刀：`audio-book-generator`

## 技术说明

Node.js 服务入口是 `npm start`（`node src/server.js`）。依赖是 `pdfjs-dist`（抽 PDF 文字）、`node-html-parser`（解析 HTML 书稿）和 `tinyld`（语言判断）。

环境变量与配置：

| 名字 | 作用 |
| --- | --- |
| `PORT` | 默认 `4173` |
| `HOST` | 默认 `127.0.0.1` |
| `LIBRARY_DIR` | 书库目录，默认 `<仓库>/data` |
| `INDEX_TTS_URL` | 本地朗读服务地址；未设置时读取书库里的 `tts.json` |
| `AUDIOBOOK_TRANSLATION_BASE_URL` | 可选翻译接口 |
| `AUDIOBOOK_TRANSLATION_MODEL` | 可选翻译模型名 |
| `AUDIOBOOK_TRANSLATION_API_KEY` | 可选翻译钥匙 |

把 `config/tts.example.json` 抄成书库中的 `tts.json` 即可改朗读地址。示例里的 `baseUrl` 是 `http://127.0.0.1:7860`，`lang` 取 `ZH`、`EN`、`JA`、`AR`、`ES` 之一，`durationFactor` 默认 `1`。参考音色文件是书库目录下的 `voice-ref.wav`。正文按最多 320 字切成一段再送去合成。

`client/macos` 是 macOS 14 上的 Swift 包，可执行文件名是 `Audiobook`，和上面同一个本机队列对话。翻译只在你填了翻译环境变量时才会走外部接口。
