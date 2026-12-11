<div dir="rtl">

# سمارت كور ستوديو — وكيل مساحة العمل

> Read the [English guide](README.md).

بوابة نماذج لغوية (LLM) محلية متوافقة مع واجهة OpenAI، ومعها لوحة تحكم ثنائية اللغة. البوابة توجّه الطلبات عبر [LiteLLM](https://docs.litellm.ai/)، وتوزّع الحمل على مجموعات مفاتيح متعددة، وتعيد المحاولة عند الأعطال المؤقتة، وتنتقل تلقائيًا بين المزوّدين (افتراضيًا من Gemini إلى DeepSeek) من غير ما تغيّر طريقة ربط تطبيقك. وفوق البوابة يضيف **SmartCore Studio** لوحة متابعة وخزنة مفاتيح ودردشة متعددة النماذج و**وكيل مساحة عمل** يستكشف مجلدًا محليًا ويقترح تعديلات ملفات وأوامر — وكل عملية كتابة أو إجراء على نظام التشغيل ينتظر موافقتك الصريحة قبل التنفيذ.

كل شيء يعمل على جهازك ويرتبط افتراضيًا بالعنوان المحلي (`127.0.0.1`) فقط. مفاتيح المزوّدين تبقى في ملف `.env` المحلي، ولا يُرسل أي شيء لأي جهة إلا للمزوّدين الذين تضبطهم بنفسك.

## المميزات

**البوابة**
- نقطة اتصال واحدة متوافقة مع OpenAI على `http://127.0.0.1:4000/v1` للمكتبات والسكربتات وأدوات مثل Cline وRoo Code وContinue.dev وOpen WebUI.
- مجموعات نماذج بانتقال احتياطي تلقائي: `smart-core` (من Gemini 2.5 Flash إلى DeepSeek Chat) للشغل اليومي السريع، و`smart-reasoning` (من Gemini 2.5 Pro إلى DeepSeek Reasoner) للتحليل الأعمق.
- إعادة محاولات ومهلات زمنية وفترات تهدئة وانتقال عند تجاوز نافذة السياق، وكلها مضبوطة في `config.yaml`.
- موازنة حمل بمفاتيح متعددة: عيّن `GEMINI_API_KEYS=key1,key2` (أو `GEMINI_API_KEY_1` و`GEMINI_API_KEY_2`) فتتوسع النشرات تلقائيًا في مجموعة متوازنة — وتبقى الأسرار مراجع `os.environ/...` فقط، من غير قيم حقيقية داخل YAML.
- إعدادات توجيه جاهزة: `default` و`free-tier` (تضيف نماذج Groq وOpenRouter المجانية لسلسلة الاحتياطي) و`coding` (تضيف نموذج Groq سريع لوكلاء البرمجة).
- مصادقة بمفتاح رئيسي (`LITELLM_MASTER_KEY`)، وافتراضيات محلية فقط، وتهيئة `.env` بأمر واحد (`--init`)، وتشغيل بمزوّد واحد مؤقتًا (`--allow-partial-providers`)، وتشخيص (`--doctor`)، وإحصائيات استخدام محلية من غير تخزين نصوص أو مفاتيح (`--stats`).

**الاستوديو (واجهة ويب + تطبيق سطح مكتب)**
- واجهة ثنائية اللغة: عربي RTL / إنجليزي LTR (React + TypeScript مبنية بـ Vite).
- لوحة قيادة برسوم موثوقية وتحليلات لمجموعات النماذج.
- خزنة مفاتيح لإدارة مفاتيح المزوّدين محليًا، مع تبديل فوري للمزوّد والمفتاح داخل الدردشة.
- دردشة متعددة النماذج مع أمري `/web` و`/image`.
- صفحة تكاملات وتشخيص محلي وإعدادات.
- غلاف Electron لسطح المكتب مع أيقونة في شريط النظام، وسكربت لبناء مثبّت ويندوز ونسخة محمولة (`desktop/build-win.ps1`).

**وكيل مساحة العمل والرفقاء**
- مستكشف مساحة عمل محلي معزول: تصفّح وابحث في مجلد تختاره، مع استبعاد المسارات الحساسة (`.env` و`.ssh` و`.git` وغيرها).
- تعديلات الملفات وأوامر الطرفية المقترحة من الدردشة تمر على قائمة موافقة — لا يُكتب ولا يُنفَّذ شيء قبل موافقتك.
- وكيل متصفح مبني على Playwright ووكيل استخدام كمبيوتر، وكلاهما خلف نموذج الموافقة نفسه.
- إضافة متصفح Chrome/Edge بنظام Manifest V3 في `extension/`: رفيق في اللوحة الجانبية لأي صفحة، وجسر دردشة ويب محمي برمز اقتران يصلها بالاستوديو المحلي.
- استوديو صور واستوديو فيديو (بمفتاحك الخاص BYOK).

سمارت كور يحسّن الاعتمادية لكنه لا يضمن التشغيل الدائم: التوفر يظل مرتبطًا بشبكتك وحسابات المزوّدين وحصصهم والنماذج التي تضبطها.

## المعمارية

```mermaid
flowchart TD
    subgraph Clients["Clients"]
        SDK["OpenAI-compatible apps\n(SDKs / Cline / Continue / Open WebUI)"]
        UI["Studio Web UI\n(app/ — React + TypeScript)"]
        Desk["Desktop App\n(desktop/ — Electron)"]
        Ext["Browser Extension\n(extension/ — MV3 side panel)"]
    end

    subgraph Local["Your machine (loopback only)"]
        Studio["Studio Backend\n(scripts/studio_api.py — FastAPI)"]
        Agent["Workspace / Browser / Computer Agents\n(scripts/workspace_agent.py et al.)"]
        Approval["Human Approval Queue\n(file edits & OS actions)"]
        Gateway["LLM Gateway\n(LiteLLM, config.yaml)"]
        State[("Local state\n.env + .smartcore/")]
    end

    subgraph Providers["Providers (your keys)"]
        Gemini["Gemini 2.5 Flash / Pro"]
        DeepSeek["DeepSeek Chat / Reasoner"]
        Other["Groq / OpenRouter\n(presets, optional)"]
    end

    SDK -->|"Bearer LITELLM_MASTER_KEY"| Gateway
    Desk --> UI
    UI --> Studio
    Ext -->|"pairing token"| Studio
    Studio --> Agent
    Agent --> Approval
    Studio --> Gateway
    Studio --- State
    Gateway -->|"primary"| Gemini
    Gateway -->|"fallback"| DeepSeek
    Gateway -->|"preset routes"| Other
```

كيف يسير الطلب:

1. يرسل عميل متوافق مع OpenAI طلبًا إلى البوابة المحلية (`/v1`) بالمفتاح الرئيسي.
2. يوجّه LiteLLM الطلب إلى نشرة مضبوطة، موازنًا بين مجموعة المفاتيح ومطبقًا قواعد إعادة المحاولة والاحتياطي من `config.yaml`.
3. دردشة الاستوديو تستخدم مفاتيح المزوّدين المضبوطة نفسها وتسجّل بيانات محادثة محلية، وتُحفظ إحصائيات الاستخدام محليًا من غير تخزين نصوص الرسائل.
4. الوكلاء الاختياريون (مساحة العمل والمتصفح واستخدام الكمبيوتر والوسائط) يعملون عبر وحدات ومسارات خلفية منفصلة، وتُعرض تعديلات الملفات وإجراءات نظام التشغيل لموافقتك قبل التنفيذ.

حدود الأمان: الاستوديو لوحة تحكم محلية تصل إلى الأسرار والملفات وإجراءات نظام التشغيل، لذلك يرتبط بالعنوان المحلي فقط، ويرفض الأقران عن بُعد وقيم Host/Origin غير المحلية، ويحمي مسارات `/api/*` الحساسة برمز جلسة لكل عملية. والبوابة تصادق بـ `LITELLM_MASTER_KEY` وهي محلية فقط أيضًا. لا تعرّض أيًا منهما مباشرة لشبكة محلية أو للإنترنت.

## البدء السريع

### 1. الاستنساخ والتثبيت

```bash
git clone https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent.git
cd SmartCore-Studio-Workspace-Agent
python -m venv .venv
```

فعّل البيئة:

```powershell
# Windows PowerShell
.\.venv\Scripts\Activate.ps1
```

```bash
# macOS / Linux
source .venv/bin/activate
```

ثبّت الاعتمادية المثبتة الإصدار (Python 3.10+):

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

### 2. تهيئة `.env` والأسرار

```bash
python scripts/start_proxy.py --init
```

هذا ينشئ `.env` من `.env.example` ويولّد `LITELLM_MASTER_KEY` آمنًا. بعدها افتح `.env` وأضف بيانات المزوّدين (انظر [الإعدادات](#الإعدادات)). لا ترفع `.env` أو بيانات حقيقية إلى المستودع أبدًا.

### 3. التحقق والتشخيص وتشغيل البوابة

```bash
python scripts/start_proxy.py --check-only
python scripts/start_proxy.py --doctor
python scripts/start_proxy.py
```

لو عندك مفتاح مزوّد واحد فقط حاليًا، شغّل بوضع المزوّد الجزئي:

```bash
python scripts/start_proxy.py --allow-partial-providers
```

اختصارات المنصات: `.\Run_LiteLLM.bat` أو `.\run.ps1` على ويندوز، و`./run.sh` على macOS/Linux. نقطة الاتصال الافتراضية هي `http://127.0.0.1:4000/v1`.

### 4. تشغيل SmartCore Studio

```bash
# Build the React UI
cd app
npm install
npm run build

# Run in your browser via the Studio backend
cd ..
python scripts/studio_api.py --open
```

أو شغّل تطبيق Electron لسطح المكتب (مع أيقونة شريط النظام):

```bash
cd desktop
npm install
npm start
```

لبناء مثبّت ويندوز مستقل (`.exe`) ونسخة محمولة:

```powershell
.\desktop\build-win.ps1
```

### 5. ربط عميل

| الإعداد | القيمة |
| --- | --- |
| Base URL | `http://127.0.0.1:4000/v1` |
| API key | قيمة `LITELLM_MASTER_KEY` |
| Model | `smart-core` (سريع) أو `smart-reasoning` (تفكير أعمق) |

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:4000/v1",
    api_key="YOUR_LITELLM_MASTER_KEY",
)
resp = client.chat.completions.create(
    model="smart-core",
    messages=[{"role": "user", "content": "Hello!"}],
)
print(resp.choices[0].message.content)
```

### الإعدادات الجاهزة والإحصائيات والتشخيص

```bash
python scripts/presets.py --list
python scripts/start_proxy.py --preset free-tier --check-only
python scripts/start_proxy.py --init --preset coding

python scripts/start_proxy.py --stats
python scripts/stats.py --hours 24 --json
python scripts/doctor.py --offline --allow-partial-providers
```

### Docker Compose (البوابة فقط)

```bash
docker compose up -d
docker compose ps
docker compose logs -f smartcore
docker compose down
```

منفذ الحاوية منشور على `127.0.0.1` فقط افتراضيًا.

## الإعدادات

كل الأسرار تعيش في `.env` (المنشأ من `.env.example`)، و`config.yaml` يحتوي مراجع `os.environ/...` فقط.

| المتغير | مطلوب؟ | الغرض |
| --- | --- | --- |
| `GEMINI_API_KEY` | نعم (الإعداد الافتراضي) | مفتاح Google AI Studio للنماذج الأساسية |
| `DEEPSEEK_API_KEY` | نعم (الإعداد الافتراضي) | مفتاح DeepSeek للنماذج الاحتياطية |
| `GEMINI_API_KEYS` / `DEEPSEEK_API_KEYS` | لا | مجموعات مفاتيح مفصولة بفواصل لموازنة الحمل |
| `GROQ_API_KEY` | لا | نماذج Groq في إعدادي `free-tier` و`coding` |
| `OPENROUTER_API_KEY` | لا | نماذج OpenRouter المجانية في إعداد `free-tier` |
| `OPENAI_API_KEY` | لا | مزوّد اختياري / استوديو الصور والفيديو |
| `FAL_KEY` | لا | مزوّد وسائط اختياري لاستوديو الصور والفيديو |
| `LITELLM_MASTER_KEY` | نعم | مفتاح مصادقة البوابة (يُولَّد تلقائيًا بـ `--init` ويبدأ بـ `sk-`) |
| `HOST` / `PORT` | لا | عنوان الاستماع المحلي لـ `scripts/start_proxy.py` (افتراضيًا `127.0.0.1` / `4000`) |

لتخصيص التوجيه عدّل `config.yaml`: النشرات التي تشترك في `model_name` نفسه تكوّن مجموعة متوازنة الحمل، و`router_settings.fallbacks` و`context_window_fallbacks` يحددان سلاسل الاحتياطي. تحقق بعد كل تغيير:

```bash
python scripts/check_config.py config.yaml --check-versions
python scripts/check_config.py config.yaml --env-file .env --check-env
```

حالة التشغيل المحلية (الإعدادات والمحادثات والمقاييس وبيانات الوسائط وحالة الجسر ومساحة العمل) تعيش في `.smartcore/` ولا ينبغي رفعها للمستودع.

## بنية المشروع

```text
.
├── app/                  # Studio web UI (React + TypeScript + Vite, Arabic RTL / English LTR)
│   └── src/
│       ├── components/   # Dashboard, Chat, Key Vault, Browser, Computer Use, Media, …
│       ├── api.ts        # HTTP API client for the Studio backend
│       └── i18n.ts       # Arabic/English strings
├── desktop/              # Electron shell (tray, Windows packaging via build-win.ps1)
├── extension/            # Chrome/Edge MV3 side-panel companion + Web Chat Bridge
├── scripts/              # Python backend and tooling
│   ├── start_proxy.py    # Gateway launcher (--init / --doctor / --stats / --preset)
│   ├── studio_api.py     # Studio backend (FastAPI app composition)
│   ├── studio_*_routes.py# Focused route modules (chat, workspace, browser, media, …)
│   ├── workspace_agent.py# Sandboxed workspace explorer + approval queue
│   ├── browser_agent.py  # Playwright browser agent
│   ├── computer_agent.py # Computer-use agent
│   ├── web_bridge.py     # Extension bridge manager
│   ├── media_studio.py   # Image/Video Studio (BYOK)
│   ├── presets.py        # Routing presets (default / free-tier / coding)
│   ├── check_config.py   # Config validation
│   ├── doctor.py         # Diagnostics
│   └── stats.py          # Local usage statistics
├── tests/                # Backend test suite (unittest)
├── docs/architecture.md  # Maintained architecture notes
├── config.yaml           # Gateway model deployments + fallback routing
├── docker-compose.yml    # Gateway container (loopback-published)
├── .env.example          # Environment template (no real secrets)
├── run.sh / run.ps1 / Run_LiteLLM.bat
└── requirements.txt      # Pinned LiteLLM proxy dependency
```

## التطوير

```bash
python -m pip install -r requirements-dev.txt
python -m unittest discover -s tests -v
python scripts/check_config.py config.yaml --check-versions
cd app && npm run build
```

## ملاحظات أمان

- احتفظ بالمضيف الافتراضي `127.0.0.1` إلا لو أضفت عمدًا TLS وقواعد جدار ناري وضوابط وصول مناسبة.
- لا تستخدم مفتاح مزوّد مكان `LITELLM_MASTER_KEY`، ودوّر أي مفتاح طُبع أو رُفع أو شُورك بالخطأ.
- عامل رموز اقتران جسر المتصفح كأسرار، وأبقِ الموافقة البشرية مفعلة لكتابة مساحة العمل وإجراءات الكمبيوتر والطرفية.
- اقرأ [SECURITY.md](SECURITY.md) قبل الإبلاغ عن ثغرة.

## الترخيص

منشور تحت [رخصة MIT](LICENSE).

من إنشاء أحمد عادل (أبو عادل) ومفتوح لمساهمات المجتمع.

</div>
