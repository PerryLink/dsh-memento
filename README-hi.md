# dsh-memento

[![npm version](https://img.shields.io/npm/v/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![CI status](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-memento/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-memento/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![npm downloads](https://img.shields.io/npm/dm/dsh-memento?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-memento)
[![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-memento?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-memento?ref=badge)

**मॉडल को सत्रों के पार महत्वपूर्ण बातें याद रखने दें, जबकि हर लेखन अनुमोदन गेट से गुजरता है और पुनर्निर्माण योग्य ऑडिट ट्रेल छोड़ता है।**

DeepSeek Harness के लिए टाइप-सेफ़ `ctx.memory` क्षमता सीम और स्थानीय SQLite प्रदाता (`node:sqlite`, WAL, `0600`, डिफ़ॉल्ट `$DSH_HOME/dsh-memento/memory.db`): इसमें `memory` और `memory_recall` टूल, फ़्रोज़न सिस्टम-प्रॉम्प्ट स्नैपशॉट इंजेक्शन, 2 ट्रैक × 2 लेयर × `agentPreset` पर सख्त प्रति-लेयर वर्ण बजट, और रीड-ओनली (ऑप्ट-इन प्रपोज़) stdio MCP सर्वर `dsh-memento-mcp` शामिल हैं।

<!-- automd:compat -->
> संगतता: DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `^24.22.3 || >=26.13.1` · लाइसेंस `Apache-2.0` · अंतिम सत्यापन `dsh-v0.4.0-rc.1` (2026-12-24)
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm कुल डाउनलोड: **32,702** (2026-08-14 से 2026-12-21, [आधिकारिक API](https://api.npmjs.org/downloads/point/2026-08-14:2026-12-21/dsh-memento); npm आधिकारिक गणना, CI/मिरर/बॉट सहित)
<!-- /automd:npm-downloads -->

[简体中文](README.md) · [English](README-en.md) · [Español](README-es.md) · [Português](README-pt.md) · [हिन्दी](README-hi.md)

```sh
dsh plugin --profile web add dsh-memento
```

![Real screenshot of dsh-memento Memory drawer in DeepSeek Harness Web UI showing entries across four layers, character budget bars, and audit tail](docs/assets/dsh-memento-hero-real.png)

*वास्तविक स्क्रीनशॉट (2026-12-13, DSH `dsh-v0.3.0-rc.1` Web UI, 1440×900): `/memory` द्वारा लिखी गई 5 प्रविष्टियाँ, लेयर बजट बार और ऑडिट टेल दिखाता Memory ड्रॉअर; सेटिंग्स पृष्ठ का स्क्रीनशॉट [docs/assets/dsh-memento-settings-real.png](docs/assets/dsh-memento-settings-real.png) पर।*

*कम्युनिटी प्लगइन, DeepSeek से संबद्ध नहीं। मुख्य रिपॉजिटरी: <https://github.com/PerryLink/dsh-memento> ([Gitee मिरर](https://gitee.com/perrylink/dsh-memento))।*

## यह क्या है

`dsh-memento` DeepSeek Harness के लिए **सीमित, ऑडिट योग्य, पोर्टेबल और अनुमतित** स्थानीय मेमोरी सीम प्रदान करता है: `user` और `agent` ट्रैक × `user-global` और `workspace` लेयर × `agentPreset` अलगाव, प्रत्येक सख्त वर्ण बजट के साथ। 0.6.x श्रृंखला `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `ctx.memory.propose()` बस, `sharedUserGlobals`, वैकल्पिक `storageBackend: 'json'`, और `shell.overlay` ड्रॉअर जोड़ती है; 0.7.0 सीमित एकल-अनुमोदन बैच आयात के लिए `BatchImportApprovalWindow` (`lib/batch-import.mjs`) जोड़ता है। इसका डिज़ाइन [Claude Code `CLAUDE.md`](https://code.claude.com/docs/en/memory) (स्तरित सादा-टेक्स्ट पारदर्शिता), [Codex `AGENTS.md`](https://developers.openai.com/codex/cli/agents-md) (वर्कस्पेस-स्कोप्ड स्वचालित इंजेक्शन), और Hermes `memory.md` (टूल परत के बजाय सेवा के भीतर लेखन अनुमोदन लागू करना) से सीख लेता है।

![dsh-memento architecture diagram showing session writes passing budget checks and the in-service approval gate into memory.db, frozen snapshot injection on next session assemble, and read-only MCP access](docs/assets/dsh-memento-flow-v5-light.svg)

*आर्किटेक्चर: लेखन बजट जांच और इन-सर्विस अनुमोदन गेट (`writePolicy` `ask`/`auto`/`off`) से गुजरकर `$DSH_HOME/dsh-memento/memory.db` में जाते हैं; अगले सत्र का पहला असेंबल फ़्रोज़न स्नैपशॉट (`order: -50`) इंजेक्ट करता है; MCP एंडपॉइंट डिफ़ॉल्ट रूप से रीड-ओनली है।*

## त्वरित शुरुआत

1. **इंस्टॉल करें** (npm अनुशंसित; कोई बिल्ड चरण नहीं; सक्रिय करने के लिए प्रोफ़ाइल पुनरारंभ करें):

   ```sh
   # npm चैनल (अनुशंसित)
   dsh plugin --profile web add dsh-memento
   # git चैनल (नवीनतम main; git+https://github.com/PerryLink/dsh-memento.git के समतुल्य)
   dsh plugin --profile web add github:PerryLink/dsh-memento
   ```

2. **न्यूनतम कॉन्फ़िगरेशन** (सीधे काम करता है; उदाहरण लेखन नीति और बजट स्पष्ट करता है):

   ```yaml
   - insert:
       - id: memento
         name: dsh-memento
         config:
           writePolicy: ask
           budgets:
             user:
               userGlobal: 2000
               workspace: 2000
             agent:
               userGlobal: 4000
               workspace: 4000
   ```

3. **सत्यापित करें और अनइंस्टॉल करें**:

   ```sh
   dsh --profile web --dump-config | grep -A3 'id: memento'
   # Windows PowerShell
   dsh --profile web --dump-config | Select-String 'id: memento'
   # सत्र में: /memory budgets और /memory list
   # अनइंस्टॉल: dsh plugin --profile web remove dsh-memento (स्थानीय DB और सत्र लॉग सुरक्षित रखता है)
   ```

### रनटाइम ओवरहेड और अनुमतियों का सारांश

| आयाम | विवरण |
|---|---|
| माउंटेड सतहें | `memory` और `memory_recall` टूल, `/memory` कमांड, `shell.overlay` रीड-ओनली ड्रॉअर, Settings अनुभाग, और `dsh-memento-mcp` stdio सर्वर |
| घोषित अनुमतियाँ | `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `credentials:none` |
| रूट और सीमा | तीन रीड-ओनली पैनल रूट (`/api/memento/entries\|audit\|proposals`) `auth: 'required'` लागू करते हैं; हर लेखन इन-सर्विस अनुमोदन गेट से गुजरता है |
| नेटवर्क और निर्भरताएँ | कोर प्लगइन में शून्य नेटवर्क, शून्य क्रेडेंशियल और शून्य टेलीमेट्री (वैकल्पिक `dsh-memento/embedding-openai` केवल बाहरी साथी प्लगइन द्वारा आयात); बिना नेटिव कंपाइलेशन के अंतर्निहित `node:sqlite` का उपयोग करता है |

### DSH Desktop Market से इंस्टॉल करें

DSH Desktop Market में सभी PerryLink प्लगइन ब्राउज़ करें: **Market → Sources → Add Source → पेस्ट करें** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ Select**। इंस्टॉलेशन अभी भी npm पहचान सत्यापन और आपकी पुष्टि से होकर गुजरता है।

## मुख्य क्षमताएँ

- **अलंघनीय इन-सर्विस अनुमोदन गेट**: प्रत्येक लेखन पथ (`add` / `replace` / `remove` / `seed`) `ctx.memory` के भीतर अनुमोदन वॉटरफ़ॉल से गुजरता है; `writePolicy` (`ask` / `auto` / `off`) मॉडल से छिपा रहता है, पेलोड में संशोधित किया जाने वाला पूरा टेक्स्ट होता है, और अस्वीकृत लेखन ऑडिट किए जाते हैं।
- **मेमोरी डेटा है, निर्देश नहीं**: फ़्रोज़न स्नैपशॉट स्पष्ट डेटा सीमाएँ घोषित करते हैं और `[source:...] [scope:...]` टैग रेंडर करते हैं; `writePolicy: auto` डिफ़ॉल्ट रूप से केवल `dsh-memento`, `command`, और `proposal` पर भरोसा करता है जबकि टूल/बाहरी लेखन या इंजेक्शन/सीक्रेट पैटर्न को मानव अनुमोदन पर भेजता है।
- **सख्त वर्ण बजट और स्पष्ट त्रुटियाँ**: प्रति-ट्रैक, प्रति-लेयर सख्त सीमा लागू करता है और चुपचाप काटने के बजाय संरचित `BUDGET_EXCEEDED` या `AMBIGUOUS_MATCH` त्रुटियाँ लौटाता है।
- **अनुकूली ऑडिट ट्रेल**: स्नैपशॉट `system/message` में अक्षरशः जाते हैं; लेखन `approval/asked` + `approval/decided` और प्लगइन `audit` तालिका से पुनर्निर्माण योग्य हैं, और `/memory audit` होस्ट सत्र-इवेंट स्थिति बताता है।

### टूल, कमांड और MCP सर्वर

| सतह | प्रकार | विवरण |
|---|---|---|
| `memory` | टूल | Save/Skip मार्गदर्शन के साथ `add` / `replace` / `remove` / `consolidate` / `query` / `propose` |
| `memory_recall` | टूल | सीमित मेमोरी खोज तथा हाल के दृश्यमान सत्र-इतिहास स्निपेट (चेन-ऑफ़-थॉट शामिल नहीं) |
| `/memory` | कमांड | `list` · `query` · `add` · `remove` · `consolidate` · `curate` · `proposals` · `budgets` · `audit` · `export` · `import <path>` · `adapters` |
| `dsh-memento-mcp` | stdio MCP | NDJSON JSON-RPC 2.0; डिफ़ॉल्ट रूप से रीड-ओनली `memory_search` / `memory_stats`; `DSH_MEMENTO_MCP_PROPOSE=1` से `memory_propose` सक्षम |
| Web ड्रॉअर और Settings | क्लाइंट | `shell.overlay` रीड-ओनली ड्रॉअर (ब्राउज़/खोज/बजट/ऑडिट) + लाइव `.volatile()` सेटिंग्स |

बाहरी MCP क्लाइंट (जैसे Claude Desktop या Codex) रीड-ओनली खोज के लिए `DSH_MEMENTO_DB_PATH` (डिफ़ॉल्ट `$DSH_HOME/dsh-memento/memory.db`) के साथ `npx -y dsh-memento-mcp` चला सकते हैं।

### `dsh-memory-protocol` v1 और एडाप्टर

खुले [docs/protocol-v1.md](docs/protocol-v1.md) क्रॉस-प्लगइन अनुबंध और अनुरूपता सूट को लागू करता है, साथ ही `ctx.memoryAdapters` के माध्यम से अंतर्निहित शुद्ध-डेटा एडाप्टर (`mem0`, `hermes-memory-md`, `claude-code-memory-md`) — देखें [docs/adapters-guide.md](docs/adapters-guide.md)।

### उदाहरण

देखी गई सफलता (`dsh-memento-mcp` पर `memory_stats`):

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"memory_stats","arguments":{}}}
```

```json
{"total":3,"namespaces":[{"track":"agent","scope":"user-global","count":1},{"track":"agent","scope":"workspace","count":1},{"track":"user","scope":"workspace","count":1}]}
```

देखी गई विफलता शाखा (`query` के बिना `memory_search`):

```text
{"jsonrpc":"2.0","id":10,"result":{"content":[{"type":"text","text":"invalid arguments: query must be a non-empty string"}],"isError":true}}
```

## कॉन्फ़िगरेशन

सभी सेटिंग्स Schemastery `Config` फ़ील्ड हैं जो अमान्य होने पर लोड पर स्पष्ट विफल होती हैं। `enabled` को छोड़कर हर कुंजी `.volatile()` है और DSH Settings (नेमस्पेस `memento`) में लाइव संपादित की जा सकती है।

सबसे अधिक प्रयुक्त कुंजियाँ:

| कुंजी | डिफ़ॉल्ट | अर्थ |
|---|---|---|
| `enabled` | `true` | मुख्य टॉगल; `false` सभी सेवाएँ, टूल, स्नैपशॉट, कमांड और पैनल हटा देता है |
| `panel.enabled` | `true` | फ़्लोटिंग Web पैनल बटन दिखाएं या छिपाएं |
| `dbPath` | `''` → `$DSH_HOME/dsh-memento/memory.db` | स्थानीय SQLite पथ (पूर्ण या `$DSH_HOME` के सापेक्ष) |
| `budgets.user.userGlobal` | `2000` | `user` / `user-global` के लिए सख्त वर्ण बजट |
| `writePolicy` | `'ask'` | डिफ़ॉल्ट लेखन नीति: `ask` / `auto` / `off` (मॉडल से छिपी) |
| `language` | `'en'` | मॉडल-दृश्यमान टेक्स्ट और कमांड आउटपुट की भाषा: `en` / `zh` |
| `retrieval.vector` | `false` | सिमेंटिक रिकॉल टॉगल; प्रदाता न होने पर सबस्ट्रिंग पर सुरक्षित फ़ॉलबैक |

सभी **26 आधार कुंजियों + 0.6.0 परिवर्धनों** (`commandListLimit`, `commandAuditLimit`, `snapshotRefresh`, और `storageBackend` सहित) और प्रोफ़ाइल पैच उदाहरणों के लिए [docs/configuration.md](docs/configuration.md) देखें।

## सामान्य प्रश्न (FAQ)

### मेमोरी कहाँ संग्रहीत होती है, और क्या यह सत्र लॉग में लीक होती है?

मेमोरी शून्य नेटवर्क और शून्य क्रेडेंशियल के साथ स्थानीय रूप से `$DSH_HOME/dsh-memento/memory.db` (`node:sqlite`, WAL, POSIX `0600`) में रहती है। ऑडिटेबिलिटी के लिए केवल प्रॉम्प्ट में इंजेक्ट किया गया फ़्रोज़न स्नैपशॉट टेक्स्ट `system/message` में जाता है; डेटाबेस कभी आपकी मशीन से बाहर नहीं जाता और अनइंस्टॉल करने पर सुरक्षित रहता है।

### जब होस्ट `memory/*` सत्र इवेंट को नहीं पहचानता तो क्या ऑडिटिंग टूट जाती है?

नहीं। अनुकूली गेट बंद रहता है ताकि सत्र लोड करने योग्य रहें, जबकि `approval/asked` + `approval/decided` जोड़े और प्लगइन की `audit` तालिका पूर्ण लेखन ऑडिटेबिलिटी बनाए रखती है और `/memory audit` होस्ट स्थिति स्पष्ट रूप से बताता है।

### क्या यह अन्य प्लगइन के साथ टकराएगा?

नहीं। टूल नेमस्पेस्ड हैं, चार सेवा कुंजियाँ (`memory`, `memoryAdapters`, `memoryEmbedding`, `memoryRetrieval`) गैर-कोर हैं, ड्रॉअर सार्वजनिक `shell.overlay` स्लॉट में माउंट होता है, और कोई ग्लोबल या बिल्ट-इन पंक्ति नहीं बदली जाती।

### क्या यह भरने पर चुपचाप काट देता है, और ओवरहेड क्या है?

कभी नहीं। भरी हुई परतें संरचित `BUDGET_EXCEEDED` त्रुटियाँ फेंकती हैं। प्रदाता शून्य मॉडल कॉल वाला एकल-कनेक्शन स्थानीय सिंक्रोनस SQLite स्टोर है, और प्रॉम्प्ट-कैश स्थिरता के लिए फ़्रोज़न स्नैपशॉट प्रति सत्र एक बार रेंडर होते हैं।

## सुरक्षा सीमाएँ

- **केवल सार्वजनिक सीम**: होस्ट के आंतरिक भागों को पैच किए बिना `tools`, `systemPrompt`, और आधिकारिक अनुमोदन सीम का उपयोग करता है।
- **कोर में शून्य नेटवर्क और शून्य क्रेडेंशियल**: स्थानीय `0600` SQLite स्टोर; वैकल्पिक `dsh-memento/embedding-openai` फ़ैक्टरी कोर प्लगइन द्वारा कभी आयात नहीं की जाती और तभी चलती है जब उपयोगकर्ता साथी प्लगइन इंस्टॉल करे और `retrieval.embeddingId` सेट करे।
- **स्पष्ट विफलता**: दूषित DB, नए स्कीमा या सीमा से बाहर के संपादन तुरंत विफल होते हैं।
- **एक प्रक्रिया, एक DB**: `$DSH_HOME` साझा करने वाली समवर्ती प्रक्रियाएँ SQLite last-writer-wins लॉकिंग का पालन करती हैं।
- **पॉइज़निंग सुरक्षा**: स्पष्ट डेटा-सीमा हेडर, `[source:...] [scope:...]` टैग, `auto` विश्वसनीय-स्रोत allowlist, और मानव अनुमोदन पर सर्वोत्तम-प्रयास इंजेक्शन/सीक्रेट एस्केलेशन।

## अनुमतियाँ और डेटा

- **घोषित अनुमतियाँ**: `harness:tool`, `filesystem:read`, `filesystem:write`, `network:none`, `subprocess:none`, `shell:none`, `python:none`, `credentials:none`।
- **संग्रहण**: स्थानीय `$DSH_HOME/dsh-memento/memory.db` (या वैकल्पिक `memory.json`)।
- **टेलीमेट्री**: कोई नहीं। PerryLink को कोई एनालिटिक्स, खाता या डेटा ट्रांसमिशन नहीं — देखें [PRIVACY.md](PRIVACY.md)।

## ज्ञात सीमाएँ

- **`memory/*` सत्र इवेंट होस्ट रजिस्ट्री समर्थन की प्रतीक्षा में हैं**: समर्थन मिलते ही अनुकूली गेट स्वतः उत्सर्जन सक्षम कर देगा।
- **`ask` को उत्तरदाता चाहिए**: UI/ACP उत्तरदाता के बिना लेखन सुरक्षित रूप से विफल होते हैं (हेडलेस सेटअप के लिए स्पष्ट रूप से `unattendedWrites` उपयोग करें)।
- **सर्वोत्तम-प्रयास इंजेक्शन पहचान**: `auto` के तहत स्पष्ट पैटर्न एस्केलेट करता है लेकिन सैनिटाइज़र नहीं है; स्रोत allowlist और अनुमोदन गेट ही सीमा बने रहते हैं।
- **कोई FTS5 इंडेक्स नहीं**: डिफ़ॉल्ट खोज केस-इनसेंसिटिव `instr` सबस्ट्रिंग मिलान (CJK-सुरक्षित) का उपयोग करती है।

## अंतर-संचालनीयता

- **शून्य नेमस्पेस टकराव**: केवल `memory`, `memoryAdapters`, `memoryEmbedding`, और `memoryRetrieval` प्रदान करता है; पैनल रूट `auth: 'required'` के साथ समर्पित उपसर्ग उपयोग करते हैं।
- **अनुमोदन वॉटरफ़ॉल डेलिगेशन**: `approval/request` पर सख्त `next()` डेलिगेशन के साथ सुनता है ताकि अन्य प्लगइन कभी वंचित न हों।
- **स्थिर सत्यापन**: DSH `0.4.0-rc.1` पर सत्यापित; `dsh-plugin-doctor` K10–K13 सभी `pass`।

## संगतता

| आयाम | स्थिति |
|---|---|
| Harness | DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0` (अंतिम सत्यापन `dsh-v0.4.0-rc.1`, 2026-12-24; देखें [docs/compatibility.md](docs/compatibility.md)) |
| Node | `^24.22.3 \|\| >=26.13.1` (अंतर्निहित `node:sqlite`) |
| प्लेटफ़ॉर्म | Windows / macOS / Linux (शून्य नेटिव कंपाइलेशन) |
| मॉडल | कोई भी |

## विकास और पारिस्थितिकी तंत्र

```sh
npm install
npm test
npm run lint && npm run test:conformance
npm run typecheck:ci && npm run check:client
npm run check:coverage && npm run check:readmes
npm run verify:self-contained && npm run verify:artifacts
```

विषय: `dsh`, `dsh-plugin`, `deepseek-harness`, `memory`, `agent-memory`, `approval`, `audit`, `sqlite`, `cordis`

- मिरर और वितरण: [Gitee मिरर](https://gitee.com/perrylink/dsh-memento) · [dshfind पृष्ठ](https://dshfind.com/plugins/PerryLink/dsh-memento) · [DSH Market](https://dsh.market/) · `dsh1024` ([deepseek1024.com](https://deepseek1024.com))
- गुणवत्ता और गाइड: [OpenSSF Scorecard](https://securityscorecards.dev/viewer/?uri=github.com/PerryLink/dsh-memento) · [dsh-plugin-doctor](https://github.com/PerryLink/dsh-plugin-doctor#verified-徽章) · [इकोसिस्टम फ़ील्ड गाइड](https://perrylink.github.io/dsh-plugin-guide/)

## परिवार और श्रेय

[PerryLink](https://github.com/PerryLink) DeepSeek Harness प्लगइन परिवार का हिस्सा — संपूर्ण कैटलॉग के लिए [docs/family.md](docs/family.md) देखें। उत्पाद डिज़ाइन, सेटिंग्स UX और बग फ़िक्स के लिए [@alone-tree](https://github.com/alone-tree), [@zzproc](https://github.com/zzproc), [@Niuniu-Sir](https://github.com/Niuniu-Sir), और [@alex-debap](https://github.com/alex-debap) को धन्यवाद।

[Apache License 2.0](LICENSE) के तहत लाइसेंस प्राप्त।
