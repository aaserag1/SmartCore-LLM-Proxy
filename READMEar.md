# SmartCore LLM Proxy

[![CI](https://github.com/aaserag1/SmartCore-LLM-Proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/aaserag1/SmartCore-LLM-Proxy/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB.svg)](https://www.python.org/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

بوابة محلية متوافقة مع OpenAI توحّد الوصول إلى نماذج الذكاء الاصطناعي عبر LiteLLM، وتوزع الأحمال على مفاتيح متعددة، وتعيد المحاولة عند الأخطاء المؤقتة، ثم تنتقل تلقائيًا من Gemini إلى DeepSeek (أو باقات أخرى جاهزة) من دون تغيير إعدادات التطبيق.

> [English documentation](README.md)

## مخطط عمل البوابة (Architecture)

```mermaid
flowchart LR
    Client["التطبيق العميل\n(Hermes AI / Open WebUI / Cline / SDK)"]
    Gateway["بوابة SmartCore\nhttp://127.0.0.1:4000/v1"]

    subgraph FastRoute ["مسار السرعة: smart-core"]
        GFlash["الأساسي: Gemini 2.5 Flash\n(مفتاح واحد أو مجموعة مفاتيح)"]
        DSChat["البديل: DeepSeek Chat"]
        GFlash -->|"عند الخطأ أو 429 أو امتلاء السياق"| DSChat
    end

    subgraph ReasonRoute ["مسار التفكير: smart-reasoning"]
        GPro["الأساسي: Gemini 2.5 Pro\n(مفتاح واحد أو مجموعة مفاتيح)"]
        DSReason["البديل: DeepSeek Reasoner"]
        GPro -->|"عند الخطأ أو 429 أو امتلاء السياق"| DSReason
    end

    Client -->|"مفتاح البوابة الموحد"| Gateway
    Gateway --> FastRoute
    Gateway --> ReasonRoute
```

## المميزات

- رابط OpenAI موحّد يعمل مع Hermes AI وOpen WebUI وإضافات البرمجة مثل Cline وRoo Code وContinue.dev والبرامج الخلفية.
- إعادة محاولات، مهلة زمنية (`timeout`)، وتحويل تلقائي عند امتلاء السياق أو تعطل المزود (`smart-core` للمهام السريعة و`smart-reasoning` للتفكير العميق).
- دعم تعدد المفاتيح للمزود الواحد (`GEMINI_API_KEYS=key1,key2` و`DEEPSEEK_API_KEYS=key1,key2`) مع توزيع الحمل تلقائيًا بدون كتابة أي أسرار في ملفات YAML.
- باقات إعداد جاهزة (`default`, `free-tier`, `coding`)، تهيئة تلقائية لملف `.env` وتوليد مفتاح البوابة عبر `--init`، تشغيل بمزود واحد عبر `--allow-partial-providers`، فحص وتشخيص شامل عبر `--doctor`، وإحصائيات استخدام محلية بدون قاعدة بيانات خارجية عبر `--stats`.
- حماية البوابة بمفتاح رئيسي وربطها بالجهاز المحلي (`127.0.0.1:4000`) افتراضيًا.
- تشغيل على Windows وmacOS وLinux أو Docker Compose مع توحيد إصدار LiteLLM والتحقق منه في CI.

المشروع يحسن الاستمرارية لكنه لا يضمن عمل الخدمة بنسبة 100%، لأن التوفر يعتمد أيضًا على الشبكة وحسابات المزودين وحدود الاستخدام.

## تشغيل سريع

### 1. التثبيت

```bash
git clone https://github.com/aaserag1/SmartCore-LLM-Proxy.git
cd SmartCore-LLM-Proxy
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

ثم ثبّت الإصدار المحدد من LiteLLM:

```bash
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

### 2. إعداد المفاتيح

هيّئ ملف `.env` وولّد مفتاح `LITELLM_MASTER_KEY` تلقائياً بأمر واحد:

```bash
python scripts/start_proxy.py --init
```

ثم افتح ملف `.env` وأضف مفاتيح المزودين:

- `GEMINI_API_KEY`: مفتاح Google AI Studio (أو `GEMINI_API_KEYS=k1,k2` لتدوير أكثر من مفتاح).
- `DEEPSEEK_API_KEY`: مفتاح DeepSeek (أو `DEEPSEEK_API_KEYS=k1,k2`).
- `LITELLM_MASTER_KEY`: مفتاح البوابة الرئيسي (يتم توليده تلقائياً عند تشغيل `--init`).

لا ترفع ملف `.env` أو أي مفتاح حقيقي إلى GitHub. ملف [`config.yaml`](config.yaml) يستخدم مراجع `os.environ/...` فقط.

### 3. الفحص والتشخيص والتشغيل

```bash
python scripts/start_proxy.py --check-only
python scripts/start_proxy.py --doctor
python scripts/start_proxy.py
```

وإذا كنت تملك مفتاح مزود واحد فقط حالياً، يمكنك التشغيل باستخدام:

```bash
python scripts/start_proxy.py --allow-partial-providers
```

على Windows يمكنك أيضًا تشغيل:

```powershell
.\Run_LiteLLM.bat
# أو
.\run.ps1
```

وعلى macOS أو Linux:

```bash
./run.sh
```

العنوان الافتراضي للبوابة هو `http://127.0.0.1:4000/v1`.

### واجهة SmartCore Studio (تطبيق سطح مكتب + لوحة تحكم + شات)

تضيف واجهة **SmartCore Studio** تطبيقًا متكاملًا ثنائي اللغة (عربي RTL / إنجليزي LTR) يحتوي على لوحة تحكم، خزنة مفاتيح، شات ذكي مع تبديل الموديل والمفتاح من الداخل، التكاملات، والتشخيص:

```bash
# 1. بناء واجهة React
cd app
npm install
npm run build

# 2أ. التشغيل في المتصفح عبر الخادم المحلي
cd ..
python scripts/studio_api.py --open

# 2ب. أو تشغيل تطبيق سطح المكتب (Electron)
cd desktop
npm install
npm start

# 3. بناء ملف تثبيت مستقل لويندوز (.exe Installer + Portable)
.\desktop\build-win.ps1
```

تتضمن المنصة الآن جميع المزايا (المراحل 1–4): لوحة تحكم حديثة بنظام Command Center (رسوم دائرية للكفاءة، تحليلات مجموعات النماذج، وسجل ملوّن قابل للبحث)، خزنة المفاتيح، الشات الذكي مع إرفاق وقراءة والعمل على فولدر محلي من الجهاز (بأدوات البحث والقراءة والتعديلات والأوامر بموافقتك الصريحة)، الإضافة السريعة المدمجة داخل التطبيق وتنزيل حزمة المتصفح (`extension.zip`)، التكاملات، وكيل المتصفح `Playwright`، جسر شات الويب وإضافة المتصفح [`extension/`](extension/manifest.json)، واستوديو الصور والفيديو بنظام BYOK.

### 4. الباقات الجاهزة (Presets) وتعدد المفاتيح

يمكنك عرض أو تطبيق باقات توجيه جاهزة بأمر واحد:

```bash
python scripts/presets.py --list
python scripts/start_proxy.py --init --preset free-tier
python scripts/start_proxy.py --preset coding --check-only
```

| الباقة | النماذج المتاحة | الاستخدام الأنسب |
| --- | --- | --- |
| `default` | `smart-core`, `smart-reasoning` | Gemini أساسي + DeepSeek احتياطي |
| `free-tier` | `smart-core`, `smart-reasoning`, `groq-fast`, `openrouter-free` | سلسلة بدائل اقتصادية/مجانية متعددة المزودين |
| `coding` | `smart-fast`, `smart-core`, `smart-reasoning` | أدوات البرمجة (`Hermes AI`, `Cline`, `Roo Code`, `Continue`) |

لتشغيل أكثر من مفتاح لنفس المزود، ضع المفاتيح مفصولة بفاصلة في `.env` مثل `GEMINI_API_KEYS=key1,key2` (أو `GEMINI_API_KEY_1` و`GEMINI_API_KEY_2`).

### 5. الإحصائيات المحلية والتشخيص

لعرض عدد الطلبات ونسبة التحويل للبديل ومتوسط زمن الاستجابة واستهلاك التوكنز (بدون حفظ أي نصوص محادثات أو مفاتيح):

```bash
python scripts/start_proxy.py --stats
python scripts/stats.py --hours 24 --json
python scripts/start_proxy.py --reset-stats
```

ولتسريع الفحص بدون اتصال إنترنت استخدم `--offline`:

```bash
python scripts/doctor.py
python scripts/doctor.py --offline --allow-partial-providers
```

### 6. ربط Hermes AI أو Open WebUI أو Cline أو Python SDK

| الإعداد | القيمة |
| --- | --- |
| Base URL | `http://127.0.0.1:4000/v1` |
| API key | قيمة `LITELLM_MASTER_KEY` |
| Model | `smart-core` (سريع) أو `smart-reasoning` (تفكير عميق) |

مثال سريع باستخدام مكتبة `openai` في Python:

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:4000/v1",
    api_key="YOUR_LITELLM_MASTER_KEY",
)
resp = client.chat.completions.create(
    model="smart-core",
    messages=[{"role": "user", "content": "أهلاً!"}],
)
print(resp.choices[0].message.content)
```

| اسم النموذج في البوابة | النموذج الأساسي | النموذج الاحتياطي (Fallback) | الاستخدام الأنسب |
| --- | --- | --- | --- |
| `smart-core` | `gemini/gemini-2.5-flash` | `deepseek/deepseek-chat` | المحادثات اليومية والبرمجة السريعة |
| `smart-reasoning` | `gemini/gemini-2.5-pro` | `deepseek/deepseek-reasoner` | التحليل المعقد والتفكير العميق |

## التشغيل عبر Docker

```bash
docker compose up -d
docker compose logs -f smartcore
```

للإيقاف:

```bash
docker compose down
```

المنفذ منشور على `127.0.0.1` فقط افتراضيًا، وإصدار الصورة متزامن مع `requirements.txt` ويتم التحقق منه تلقائيًا في CI.

## تخصيص النماذج والتحقق

عدّل `config.yaml`، واجعل أي مفتاح سري مرجعًا بالشكل:

```yaml
api_key: os.environ/MY_PROVIDER_API_KEY
```

النماذج التي تحمل `model_name` نفسه تدخل في مجموعة موازنة تحميل واحدة. ويمكن وضع مجموعة مختلفة ضمن `router_settings.fallbacks` أو `router_settings.context_window_fallbacks` لتعمل كبديل.

بعد كل تعديل شغّل:

```bash
python scripts/check_config.py config.yaml --check-versions
python scripts/doctor.py
```

للمساهمة اقرأ [CONTRIBUTING.md](CONTRIBUTING.md)، وللإبلاغ الأمني اقرأ [SECURITY.md](SECURITY.md).

## الترخيص

المشروع متاح تحت [رخصة MIT](LICENSE).

تطوير أحمد عادل (أبو عادل)، والمساهمات المجتمعية مرحب بها.
