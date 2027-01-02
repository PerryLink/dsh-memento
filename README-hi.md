<div align="center">

# dsh-memento

**DeepSeek Harness के लिए सीमित, स्तरीकृत, अनुमोदन-नियंत्रित और ऑडिटेबल क्रॉस-सेशन लोकल मेमोरी सीम (`ctx.memory` + SQLite/JSON + MCP)**

वर्तमान संस्करण `v0.7.2` · `DSH >=0.3.0-rc.4 <0.5.0-0` · `Node ^24.22.3 || >=26.13.1` · `SQLite / JSON` · `Apache-2.0`

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · **हिन्दी** · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

</div>

<p align="center">
  <img src="docs/assets/dsh-memento-shot01-drawer-budgets.png" alt="dsh-memento चार-स्तरीय बजट बार और Memory ड्रॉअर का वास्तविक स्क्रीनशॉट" width="100%">
  <br><sub>वास्तविक DSH Web UI: <code>/memory budgets</code> आउटपुट और Memory ड्रॉअर के चार-स्तरीय अक्षर बजट बार</sub>
</p>

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot02-approval-escalation.png" alt="dsh-memento writePolicy: auto में अनिवार्य अनुमोदन रोक" width="100%">
      <br><sub><code>writePolicy: auto</code> में भी संवेदनशील/इंजेक्शन पैटर्न पर अनिवार्य अनुमोदन (<code>[REDACTED:secret]</code>)</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/dsh-memento-shot03-curate-consolidate.png" alt="dsh-memento /memory curate और /memory consolidate बजट पुनःप्राप्ति" width="100%">
      <br><sub><code>/memory curate</code> → <code>/memory consolidate</code> → <code>/memory budgets</code> डुप्लिकेट सफाई और बजट बचत</sub>
    </td>
  </tr>
</table>

<!-- automd:compat -->
> संगतता: DSH `>=0.4.0-rc.1 <0.5.0-0` (`0.4.1-alpha.1` डिफ़ॉल्ट PTC मोड के अनुरूप: रीड-ओनली `memory_recall` पर `isConcurrencySafe` चिह्नित) · Node `^24.22.3 || >=26.13.1` · `Apache-2.0` · सामुदायिक प्लगइन, DeepSeek से संबद्ध नहीं
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> कुल npm डाउनलोड: **32,702** (2026-08-14 से 2026-12-21, आधिकारिक npm आँकड़े)
<!-- /automd:npm-downloads -->

## समस्या और उद्देश्य

लंबे प्रोजेक्ट्स में हर नए सेशन के साथ मॉडल प्रोजेक्ट नियम और उपयोगकर्ता प्राथमिकताएँ भूल जाता है; लेकिन अनियंत्रित ऑटो-राइट से सिस्टम प्रॉम्प्ट फूलने और बिना ट्रेस के बदलाव होने का जोखिम रहता है। `dsh-memento` DeepSeek Harness को सीमित, स्तरीकृत, इन-सर्विस अनुमोदन गेट और ऑडिट लॉग वाला `ctx.memory` सीम देता है—स्थानीय SQLite (`node:sqlite`, WAL, `0600`, डिफ़ॉल्ट `$DSH_HOME/dsh-memento/memory.db`), वैकल्पिक JSON बैकएंड और डिफ़ॉल्ट रीड-ओनली stdio MCP सर्वर `dsh-memento-mcp` के साथ।

- **दो ट्रैक × दो स्कोप × सख्त कैरेक्टर बजट**: `user` / `agent` ट्रैक और `user-global` / `workspace` स्कोप को `agentPreset` के अनुसार अलग रखता है तथा कठोर कैरेक्टर सीमा (`BUDGET_EXCEEDED`, `AMBIGUOUS_MATCH`) लागू करता है।
- **इन-सर्विस अनुमोदन गेट और ऑडिट ट्रेल**: हर राइट `writePolicy` (`ask` / `auto` / `off`) से गुजरता है; `ctx.memory.propose()` प्रपोज़ल बस और `0.7.0` में जोड़ा गया `BatchImportApprovalWindow` सीमित बैच इम्पोर्ट का समर्थन करता है।
- **पोर्टेबल प्रोटोकॉल और मल्टी-सरफेस एक्सेस**: `snapshotRefresh` (`frozen` / `live` / `delta`), `recall.taskAware`, `sharedUserGlobals`, Web `shell.overlay` ड्रॉअर और `dsh-memory-protocol` v1 (`mem0` / `hermes-memory-md` / `claude-code-memory-md` एडाप्टर) का समर्थन करता है।

## आर्किटेक्चर और डेटा प्रवाह

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dsh-memento-flow-v5-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/dsh-memento-flow-v5-light.svg">
  <img alt="dsh-memento राइट अनुमोदन, स्टोरेज और फ्रोज़न स्नैपशॉट इंजेक्शन आरेख" src="docs/assets/dsh-memento-flow-v5-light.svg" width="100%">
</picture>

1. **नियंत्रित राइट और अनुमोदन गेट**: `memory` टूल, `/memory` कमांड या `ctx.memory.propose()` से आए बदलाव बजट जाँच और `writePolicy` अनुमोदन गेट से गुजरकर ऑडिट लॉग के साथ `$DSH_HOME/dsh-memento/memory.db` (या `storageBackend: 'json'`) में सहेजे जाते हैं।
2. **स्नैपशॉट इंजेक्शन और ऑन-डिमांड रिकॉल**: नए सेशन के पहले assemble पर फ्रोज़न स्नैपशॉट इंजेक्ट होता है (`live` / `delta` विकल्प उपलब्ध), जबकि `isConcurrencySafe` रीड-ओनली `memory_recall` कीवर्ड, वैकल्पिक वेक्टर खोज और `recall.taskAware` संभालता है।
3. **रीड-ओनली MCP ब्रिज और Web ड्रॉअर**: `dsh-memento-mcp` डिफ़ॉल्ट रूप से रीड-ओनली stdio MCP के रूप में चलता है (प्रपोज़ल के लिए `DSH_MEMENTO_MCP_PROPOSE=1`), और Web `shell.overlay` ड्रॉअर प्रविष्टियाँ, बजट बार व ऑडिट दिखाता है।

## 3 मिनट में शुरुआत

### 1. प्लगइन इंस्टॉल करें

```bash
dsh plugin --profile web add dsh-memento
```

### 2. न्यूनतम कॉन्फ़िगरेशन (डिफ़ॉल्ट सीधे काम करता है)

डिफ़ॉल्ट के लिए प्रोफ़ाइल रीस्टार्ट करें, या नीति व बजट बदलने के लिए profile patch में जोड़ें:

```yaml
- insert:
    - id: dsh-memento
      name: dsh-memento
      config:
        enabled: true
        writePolicy: ask
        language: en
        budgets:
          user:
            userGlobal: 2000
```

### 3. सेशन में सत्यापन करें

चार स्तरीय बजट देखने के लिए `/memory budgets` चलाएँ, या मॉडल से `memory_recall` कॉल करवाकर सहेजे गए नियम खोजें।

## कॉन्फ़िगरेशन

| कुंजी | डिफ़ॉल्ट | विवरण |
| --- | --- | --- |
| `enabled` | `true` | `ctx.memory` सेवा, टूल और स्नैपशॉट इंजेक्शन सक्षम करता है। |
| `panel.enabled` | `true` | Web UI में `shell.overlay` Memory ड्रॉअर माउंट करता है। |
| `dbPath` | `""` | कस्टम स्टोरेज पथ; खाली रहने पर `$DSH_HOME/dsh-memento/memory.db` उपयोग होता है। |
| `budgets.user.userGlobal` | `2000` | `user` ट्रैक `user-global` स्कोप की कठोर कैरेक्टर सीमा (प्रत्येक स्तर अलग से कॉन्फ़िगर योग्य)। |
| `writePolicy` | `ask` | इन-सर्विस अनुमोदन नीति: `ask` (हर राइट पर अनुमति), `auto` (सीधे सहेजें), या `off` (रीड-ओनली)। |
| `language` | `en` | पैनल, कमांड और प्रॉम्प्ट भाषा (जैसे `en` / `zh`)। |
| `retrieval.vector` | `false` | वैकल्पिक वेक्टर खोज सक्षम करता है (`./embedding-openai` जैसे एम्बेडिंग प्रदाता की आवश्यकता)। |

## टूल, कमांड और सुरक्षा सीमाएँ

- **मॉडल टूल**: `memory` (`writePolicy` व बजट के अंतर्गत CRUD, समेकन और क्यूरेशन) और `memory_recall` (रीड-ओनली, `isConcurrencySafe`, `recall.taskAware` समर्थित)।
- **स्लैश कमांड**: `/memory` में `list`, `query`, `add`, `remove`, `consolidate`, `curate`, `proposals`, `budgets`, `audit`, `export`, `import <path>` और `adapters` शामिल हैं।
- **सुरक्षा और गोपनीयता**: स्थानीय SQLite फ़ाइल `0600` अनुमति और शून्य डिफ़ॉल्ट नेटवर्क आउटबाउंड के साथ चलती है; `dsh-memento-mcp` डिफ़ॉल्ट रीड-ओनली है; बैच इम्पोर्ट `BatchImportApprovalWindow` से होकर बजट व ऑडिट बनाए रखते हैं।

## अतिरिक्त दस्तावेज़ और लाइसेंस

- आर्किटेक्चर व प्रोटोकॉल: [ARCHITECTURE.md](ARCHITECTURE.md) · [docs/protocol-v1.md](docs/protocol-v1.md) · [docs/adapters-guide.md](docs/adapters-guide.md)
- विवरण व चेंजलॉग: [docs/DETAIL.md](docs/DETAIL.md) · [CHANGELOG.md](CHANGELOG.md) · [PRIVACY.md](PRIVACY.md)
- लाइसेंस: [Apache License 2.0](LICENSE) के तहत जारी।
