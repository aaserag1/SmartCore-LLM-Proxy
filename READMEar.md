# SmartCore Studio وبوابة LLM

[![CI](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/actions/workflows/ci.yml/badge.svg)](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776AB.svg)](https://www.python.org/)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

**SmartCore Studio** مساحة عمل ثنائية اللغة للمحادثات والمشاريع المحلية وأتمتة المتصفح. توجّه البوابة المحلية المتوافقة مع OpenAI الطلبات عبر LiteLLM، وتوزّعها على مفاتيح متعددة، وتعيد المحاولة عند الأعطال المؤقتة، وتدعم الانتقال إلى مزوّد بديل.

> [English documentation](README.md)

## تنزيل SmartCore Studio لويندوز

**[نزّل ملف التثبيت لويندوز x64 مباشرةً](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/releases/latest/download/SmartCore-Studio-Setup-x64.exe)** · [ملاحظات الإصدار وبصمة SHA-256](https://github.com/aaserag1/SmartCore-Studio-Workspace-Agent/releases/latest)

شغّل ملف التثبيت وافتح **SmartCore Studio** من قائمة Start. يضم المثبّت واجهة سطح المكتب والخادم المحلي وملفات إضافة المتصفح. لتحديث تثبيت موجود، أغلق Studio من قائمة الأيقونة في منطقة الإشعارات وشغّل المثبّت على نفس مسار التثبيت. يحتفظ Studio بالمحادثات والإعدادات في مجلد بيانات المستخدم.

اضبط مزوّد نماذج من **خزنة المفاتيح**، أو اربط محادثة متصفح موجودة من **جسر الشات والإضافة**.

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

### مزايا SmartCore Studio

- واجهة عربية من اليمين لليسار وإنجليزية من اليسار لليمين، مع سجل محادثات ومستكشف مشاريع محلية وخزنة مفاتيح وأدوات تشخيص.
- اربط مجلد مشروع بالشات لفحص الملفات وتعديلها وتشغيل أوامر الطرفية بعد الموافقة. عند الموافقة على أمر طرفية، يرجع كود الخروج ومخرجات `stdout` و`stderr` إلى المحادثة تلقائيًا.
- استخدم **Skills** لتشغيل خطوات عمل قابلة لإعادة الاستخدام من الشات. أضف ملف `SKILL.md` داخل `.smartcore/skills/<name>/` في المشروع المربوط لمشاركة مهارة خاصة بالمشروع.
- أضف خوادم **MCP** وافحصها من **التكاملات والفحص**. يدعم Studio الخوادم المحلية عبر stdio وخوادم HTTP/SSE، ويطلب موافقتك عند تشغيل أداة تتطلبها.
- استخدم لقطات الشاشة كمرفقات صور مع نماذج الرؤية ومواقع الشات المتوافقة مع الجسر. يتضمن Studio وكيل متصفح عبر Playwright وأدوات للصور والفيديو.

### ربط محادثة من المتصفح

1. افتح **جسر الشات والإضافة** في Studio وافتح مجلد الإضافة المرفق مع التطبيق.
2. افتح صفحة الإضافات في Chrome أو Edge، وفعّل **Developer mode**، ثم اختر **Load unpacked** وحدّد المجلد الذي فتحه Studio.
3. افتح اللوحة الجانبية لإضافة SmartCore، وانسخ إليها **رابط Studio** و**توكن الربط المحلي** من Studio، ثم اضغط **حفظ والاتصال**.
4. افتح محادثة مسجّل الدخول إليها، مثل Gemini، واختر **جسر الشات المفتوح** في اللوحة الجانبية واربط التبويب. اختر التبويب المربوط كموديل في شات Studio.

### تشغيل أو بناء Studio من الكود المصدري

من المجلد الرئيسي للمستودع، ابنِ الواجهة ثم اختر أمر تشغيل المتصفح أو تطبيق سطح المكتب.

```powershell
npm --prefix app ci
npm --prefix app run build
python scripts/studio_api.py --open

npm --prefix desktop ci
npm --prefix desktop start
```

شغّل `.\desktop\build-win.ps1` من PowerShell لبناء ملف التثبيت ونسخة Windows المحمولة من الكود المصدري.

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
