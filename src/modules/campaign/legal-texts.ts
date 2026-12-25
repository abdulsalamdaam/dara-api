import type { LegalContext } from "@dara/database";

/**
 * Version 1 of each legal document, inserted once into an empty table
 * (campaign-seed.service.ts). From then on the admin console owns the text:
 * editing this file changes nothing on a database that already has them.
 *
 * Format: blank-line separated paragraphs, `## ` headings, `- ` lists.
 */
export const LEGAL_V1: Array<{ key: string; titleAr: string; titleEn: string; consentAt: LegalContext[]; bodyAr: string; bodyEn: string }> = [
  {
    key: "terms", titleAr: "الشروط والأحكام العامة", titleEn: "General Terms and Conditions", consentAt: ["signup"],
    bodyAr: `تحكم هذه الشروط والأحكام العامة ("الشروط") وصولك إلى منصة دارا واستخدامك لها، سواء عبر الموقع الإلكتروني (dara-sa.com و app.dara-sa.com) أو تطبيق الهاتف المحمول ("الخدمة"). تُشغّل الخدمة من قبل شركة دعم التقنية، سجل تجاري 7053341751، المملكة العربية السعودية ("دارا"، "نحن").

نطلب موافقتك على هذه الشروط عند إنشاء الحساب، ونحفظ رقم النسخة التي وافقت عليها وتاريخ الموافقة ووقتها. إذا كنت لا توافق عليها، فيرجى عدم استخدام الخدمة.

تكمّل هذه الشروط سياسةُ الخصوصية، وسياسة الاشتراكات والإلغاء والاسترداد، وسياسة النقاط والخدمات الإضافية، وشروط العروض الترويجية. عند التعارض في موضوع محدد، تُقدَّم السياسة الخاصة به.

## التعريفات

"المؤجر" هو مالك العقار أو من ينوب عنه ويدير عقاراته عبر بوابة دارا. "المستأجر" هو الطرف الذي يستأجر وحدة ويستخدم تطبيق المستأجر. "المحتوى" يشمل أي بيانات أو مستندات تُدخلها أو ترفعها في الخدمة.

## الأهلية والحسابات

يجب أن يكون عمرك 18 عاماً فأكثر وأن تتمتع بالأهلية النظامية للتعاقد. تتم المصادقة عبر رمز يُرسل إلى بريدك الإلكتروني (دون كلمة مرور)، وقد تخضع حسابات المؤجرين لمراجعة وتفعيل من قبل فريقنا.

أنت مسؤول عن دقة المعلومات التي تقدّمها، وعن الحفاظ على سرية وصولك إلى بريدك الإلكتروني، وعن جميع الأنشطة التي تتم عبر حسابك.

## الخدمة والترخيص

تتيح دارا أدوات لإدارة الصكوك والعقارات والوحدات والعقود والمستأجرين والمؤجرين والمدفوعات والدفعات والفواتير وطلبات الصيانة. نمنحك ترخيصاً محدوداً غير حصري وغير قابل للتحويل لاستخدام الخدمة لأغراضك الداخلية وفق هذه الشروط.

دارا أداة لإدارة العقارات ولا تُعدّ طرفاً في أي عقد إيجار بين المؤجر والمستأجر، ولا تقدّم استشارات قانونية أو ضريبية أو عقارية.

## الباقات والاشتراكات

تُقدَّم الخدمة عبر باقات اشتراك (المستأجرين، عقاري، المكاتب العقارية، والشركات) تختلف في المزايا وحدود الاستخدام، مثل عدد المستخدمين. يجوز لنا تعديل الباقات أو حدودها أو أسعارها مستقبلاً مع إشعار معقول، دون المساس باشتراكك القائم حتى نهاية مدته.

تخضع المدفوعات والتجديد والإلغاء والاسترداد لسياسة الاشتراكات والإلغاء والاسترداد.

عند بلوغ حد باقتك قد يتم منعك من إنشاء سجلات إضافية حتى ترقّي باقتك.

## الميزات المستقبلية والخدمات الإضافية

يشمل اشتراكك مزايا باقتك المعروضة وقت الاشتراك. ولا يعني حصولك تلقائياً ودون مقابل على كل ميزة أو خدمة نطرحها لاحقاً. قد نقدم ميزات جديدة برسوم مستقلة، أو ضمن باقات إضافية، أو بنظام النقاط، وتظهر لك التكلفة قبل الاستخدام.

## الاستخدام المقبول

توافق على استخدام الخدمة وفق الأنظمة المعمول بها في المملكة العربية السعودية فقط، وعلى عدم: إدخال بيانات غير قانونية أو مضللة؛ انتهاك حقوق الغير؛ محاولة الوصول غير المصرّح به أو تعطيل الخدمة؛ أو استخدامها لإرسال رسائل غير مرغوب فيها.

## بياناتك ومحتواك

تحتفظ بجميع حقوقك في المحتوى الذي تُدخله. أنت تقرّ بأن لديك الصلاحية النظامية لإدخال ومعالجة بيانات الأطراف الأخرى (مثل بيانات المستأجرين) وأنك حصلت على الموافقات اللازمة. نعالج هذا المحتوى نيابةً عنك لتقديم الخدمة، وفق سياسة الخصوصية.

## الفوترة الإلكترونية والامتثال الضريبي

قد تتيح الخدمة إنشاء فواتير متوافقة مع متطلبات هيئة الزكاة والضريبة والجمارك (ZATCA). تظل مسؤولاً عن صحة بياناتك الضريبية وعن امتثالك لأنظمة الفوترة والضريبة المعمول بها.

## الملكية الفكرية

تظل الخدمة وعلامة "دارا / Dara" وجميع البرمجيات والتصاميم المرتبطة بها مملوكةً لنا أو لمرخّصينا. لا يجوز نسخها أو تعديلها أو إعادة توزيعها دون إذن خطّي.

## خدمات الأطراف الثالثة

تعتمد الخدمة على مزوّدين خارجيين (مثل البريد الإلكتروني والتخزين والاستضافة وبوابات الدفع)، وعلى جهات خارجية تقدم بيانات الاستعلامات مثل إيجار. قد تتوقف خدمات هذه الجهات أو تتغير دون سيطرة منا، ويخضع استخدامها لشروطها.

## التوافر والإيقاف

نسعى لإتاحة الخدمة دون انقطاع لكننا لا نضمن ذلك. يجوز لنا تعديل الخدمة أو تعليقها أو إيقاف حسابك في حال مخالفة هذه الشروط أو لأسباب نظامية أو أمنية.

## إخلاء المسؤولية وحدودها

تُقدَّم الخدمة "كما هي" دون ضمانات صريحة أو ضمنية. إلى أقصى حد يسمح به النظام، لا نتحمل المسؤولية عن أي أضرار غير مباشرة أو تبعية أو فقدان بيانات أو أرباح ناتجة عن استخدامك للخدمة.

## التعويض

توافق على تعويضنا عن أي مطالبات أو أضرار تنشأ عن مخالفتك لهذه الشروط أو لأي نظام معمول به أو لحقوق الغير.

## النظام الواجب التطبيق وتسوية النزاعات

تخضع هذه الشروط لأنظمة المملكة العربية السعودية، وتختص الجهات القضائية المختصة في المملكة بنظر أي نزاع ينشأ عنها.

## التعديلات على الشروط

قد نحدّث هذه الشروط من وقت لآخر. ننشر كل نسخة برقمها وتاريخ سريانها، وتبقى النسخ السابقة متاحة. إذا كان التعديل جوهرياً نطلب موافقتك من جديد قبل متابعة استخدام الخدمة.

## التواصل

لأي استفسار حول هذه الشروط، تواصل معنا على info@dara-sa.com.`,
    bodyEn: `These General Terms and Conditions (the "Terms") govern your access to and use of the Dara platform, whether through the website (dara-sa.com and app.dara-sa.com) or the mobile app (the "Service"). The Service is operated by Daam Altiqnia Company, Commercial Registration 7053341751, Saudi Arabia ("Dara", "we").

We ask you to accept these Terms when you create an account, and we record the version you accepted and the date and time. If you do not agree, please do not use the Service.

These Terms are completed by the Privacy Policy, the Subscription, Cancellation and Refund Policy, the Points and Additional Services Policy, and the Promotion Terms. Where they differ on a specific subject, the policy on that subject applies.

## Definitions

"Landlord" means a property owner, or their authorised representative, who manages properties through the Dara portal. "Tenant" means a party renting a unit and using the tenant app. "Content" means any data or documents you enter or upload into the Service.

## Eligibility & accounts

You must be 18 or older and legally able to enter into a contract. Authentication is via a one-time code sent to your email (no password), and landlord accounts may be subject to review and activation by our team.

You are responsible for the accuracy of the information you provide, for keeping access to your email secure, and for all activity that occurs under your account.

## The Service & licence

Dara provides tools to manage deeds, properties, units, contracts, tenants, landlords, payments, installments, invoices and maintenance requests. We grant you a limited, non-exclusive, non-transferable licence to use the Service for your internal purposes under these Terms.

Dara is a property-management tool and is not a party to any lease between a landlord and a tenant, and does not provide legal, tax or real-estate advice.

## Plans & subscriptions

The Service is offered through subscription plans (Tenants, Aqari, Real Estate Offices and Companies) that differ in features and usage limits, such as the number of users. We may change plans, their limits or prices in future with reasonable notice, without affecting your current subscription until its term ends.

Payment, renewal, cancellation and refunds are covered by the Subscription, Cancellation and Refund Policy.

When you reach your plan limit you may be prevented from creating additional records until you upgrade.

## Future features & additional services

Your subscription includes the features of your plan as shown when you subscribed. It does not automatically include, at no charge, every feature or service we introduce later. We may offer new features for a separate fee, in additional plans, or for points, and we show you the cost before you use them.

## Acceptable use

You agree to use the Service only in compliance with applicable laws of Saudi Arabia, and not to: enter unlawful or misleading data; infringe others' rights; attempt unauthorised access to or disruption of the Service; or use it to send unsolicited messages.

## Your data & content

You retain all rights to the Content you enter. You represent that you are legally authorised to enter and process other parties' data (such as tenant data) and that you have obtained the necessary consents. We process this Content on your behalf to provide the Service, as described in the Privacy Policy.

## E-invoicing & tax compliance

The Service may enable the generation of invoices aligned with ZATCA (Zakat, Tax and Customs Authority) requirements. You remain responsible for the accuracy of your tax data and for your compliance with applicable invoicing and tax regulations.

## Intellectual property

The Service, the "Dara / دارا" brand, and all associated software and designs remain owned by us or our licensors. They may not be copied, modified or redistributed without written permission.

## Third-party services

The Service relies on third-party providers (such as email, storage, hosting and payment gateways) and on outside sources of inquiry data such as Ejar. Their services may stop or change outside our control, and your use of them is subject to their terms.

## Availability & suspension

We aim to keep the Service available without interruption but do not guarantee it. We may modify or suspend the Service, or terminate your account, if you breach these Terms or for legal or security reasons.

## Disclaimers & limitation of liability

The Service is provided "as is" without express or implied warranties. To the maximum extent permitted by law, we are not liable for any indirect or consequential damages, or loss of data or profit, arising from your use of the Service.

## Indemnification

You agree to indemnify us against any claims or damages arising from your breach of these Terms, of any applicable law, or of third-party rights.

## Governing law & disputes

These Terms are governed by the laws of the Kingdom of Saudi Arabia, and the competent courts of the Kingdom shall have jurisdiction over any dispute arising from them.

## Changes to these Terms

We may update these Terms from time to time. We publish each version with its number and effective date, and earlier versions stay available. If a change is material, we ask for your consent again before you continue using the Service.

## Contact

For any questions about these Terms, contact us at info@dara-sa.com.`,
  },
  {
    key: "privacy", titleAr: "سياسة الخصوصية", titleEn: "Privacy Policy", consentAt: ["signup"],
    bodyAr: `توضّح سياسة الخصوصية هذه كيف تجمع منصة دارا بياناتك الشخصية وتستخدمها وتحميها عند استخدامك للموقع (dara-sa.com و app.dara-sa.com) أو تطبيق الهاتف المحمول. نلتزم بنظام حماية البيانات الشخصية في المملكة العربية السعودية (PDPL) ولوائحه التنفيذية.

المسؤول عن معالجة البيانات هو شركة دعم التقنية، سجل تجاري 7053341751، المملكة العربية السعودية. للتواصل بشأن الخصوصية: info@dara-sa.com.

## البيانات التي نجمعها

بيانات الحساب: الاسم، البريد الإلكتروني، رقم الجوال، نوع الحساب (فرد/شركة)، ورموز الدخول لمرة واحدة.

بيانات الأعمال: الصكوك، العقارات، الوحدات، العقود، بيانات المؤجرين والمستأجرين (مثل الاسم والهوية الوطنية/الإقامة والجوال والعنوان الوطني)، المدفوعات والدفعات والفواتير، وأرقام الآيبان والبيانات الضريبية.

المستندات المرفوعة: مثل صور الصكوك والعقود والتوكيلات وإثباتات السداد.

بيانات تقنية: عنوان IP، نوع الجهاز والمتصفح، وسجلات الاستخدام والدخول لأغراض الأمان.

## بيانات يقدّمها المؤجرون عن المستأجرين

عندما يُدخل مؤجر بيانات مستأجر، يتصرّف المؤجر بصفته المتحكّم بتلك البيانات، وتعالجها دارا نيابةً عنه لتقديم الخدمة. يلتزم المؤجر بالحصول على الموافقات النظامية اللازمة.

## سجل الموافقات

عند موافقتك على الشروط والسياسات نحفظ رقم نسخة كل وثيقة، وتاريخ الموافقة ووقتها، وعنوان IP ونوع المتصفح، لإثبات الموافقة. نحتفظ بهذا السجل للمدة التي يستلزمها النظام حتى بعد حذف الحساب.

## كيف نستخدم بياناتك

لتقديم الخدمة وإدارة الحسابات والمصادقة عبر رمز البريد الإلكتروني؛ لإنشاء العقود والدفعات والفواتير؛ لإرسال الإشعارات ورسائل الترحيب أو التذكير المتعلقة بالخدمة؛ للدعم الفني؛ ولأغراض الأمان ومنع الاحتيال والامتثال للأنظمة.

## الأساس النظامي للمعالجة

نعالج البيانات استناداً إلى تنفيذ العقد معك، أو موافقتك، أو مصلحتنا المشروعة في تشغيل الخدمة وتأمينها، أو الامتثال لالتزام نظامي، وفق نظام حماية البيانات الشخصية.

## مشاركة البيانات والإفصاح

لا نبيع بياناتك الشخصية. قد نشاركها مع مزوّدي خدمات يعملون نيابةً عنا بموجب اتفاقيات معالجة، مثل: مزوّد البريد الإلكتروني (Resend)، وخدمات التخزين والاستضافة، ومزوّد الرسائل النصية إن وُجد، وبوابات الدفع. لا نحفظ رقم بطاقتك الكامل؛ تحتفظ به بوابة الدفع.

قد نفصح عن البيانات عند الاقتضاء النظامي، أو لجهة حكومية مختصة (مثل متطلبات الفوترة لدى هيئة الزكاة والضريبة والجمارك)، أو لحماية الحقوق والسلامة.

## نقل البيانات خارج المملكة

نسعى لاستضافة البيانات داخل المملكة أو لدى مزوّدين يلتزمون بمستوى حماية ملائم. عند أي نقل خارج المملكة، يتم ذلك وفق ضوابط نظام حماية البيانات الشخصية.

## مدة الاحتفاظ

نحتفظ بالبيانات طوال مدة استخدامك للخدمة وللمدة اللازمة للوفاء بالأغراض الموضّحة أو للالتزامات النظامية (مثل حفظ سجلات الفواتير). بعد ذلك تُحذف أو تُجهَّل.

## الأمان

نطبّق ضوابط تقنية وتنظيمية معقولة لحماية البيانات، مثل التشفير أثناء النقل والتحكم في الصلاحيات. لا توجد وسيلة نقل أو تخزين آمنة تماماً، لكننا نسعى لحماية بياناتك باستمرار.

## حقوقك

وفق نظام حماية البيانات الشخصية، يحق لك: الوصول إلى بياناتك، وطلب تصحيحها، وطلب حذفها، والاعتراض على معالجتها، وسحب موافقتك. لممارسة هذه الحقوق راسلنا على info@dara-sa.com.

## حذف الحساب والبيانات

يمكنك طلب حذف حسابك وبياناتك الشخصية في أي وقت من داخل التطبيق عبر [الإعدادات ← حذف الحساب]، أو بمراسلتنا على info@dara-sa.com. سنعالج طلبك خلال مدة معقولة، مع الاحتفاظ بما يلزمنا نظاماً فقط (مثل سجلات الفواتير).

## خصوصية الأطفال

الخدمة موجّهة للاستخدام التجاري وللبالغين (18 عاماً فأكثر)، وليست موجّهة للأطفال، ولا نجمع عمداً بيانات من هم دون 18 عاماً.

## أذونات تطبيق الهاتف

قد يطلب التطبيق الإذن بالوصول إلى الكاميرا أو الصور لرفع المستندات (مثل إثباتات السداد)، وإرسال الإشعارات لتنبيهك بالمدفوعات وطلبات الصيانة. تُستخدم هذه الأذونات فقط للأغراض المذكورة، ويمكنك إدارتها من إعدادات جهازك.

## ملفات تعريف الارتباط والتخزين المحلي

نستخدم تخزيناً محلياً ضرورياً (مثل رمز الجلسة وتفضيل اللغة) لتشغيل الخدمة. ونستخدم في موقعنا وسم Google Ads لقياس نتائج إعلاناتنا (زيارة الموقع وإتمام التسجيل). لا نرسل عبره بيانات عقاراتك أو عقودك أو مستأجريك، ويمكنك منعه من إعدادات متصفحك.

## التعديلات على هذه السياسة

قد نحدّث هذه السياسة من وقت لآخر، وننشر كل نسخة برقمها وتاريخ سريانها. إذا كان التعديل جوهرياً نطلب موافقتك من جديد.

## التواصل

لأي استفسار حول الخصوصية أو لممارسة حقوقك، تواصل معنا على info@dara-sa.com.`,
    bodyEn: `This Privacy Policy explains how the Dara platform collects, uses and protects your personal data when you use the website (dara-sa.com and app.dara-sa.com) or the mobile app. We comply with the Personal Data Protection Law (PDPL) of the Kingdom of Saudi Arabia and its implementing regulations.

The data controller is Daam Altiqnia Company, Commercial Registration 7053341751, Saudi Arabia. For privacy matters, contact: info@dara-sa.com.

## Data we collect

Account data: name, email, mobile number, account type (individual/company), and one-time login codes.

Business data: deeds, properties, units, contracts, landlord and tenant details (such as name, national ID/Iqama, mobile, national address), payments, installments and invoices, IBANs and tax data.

Uploaded documents: such as deed images, contracts, powers of attorney and payment evidence.

Technical data: IP address, device and browser type, and usage/login logs for security purposes.

## Data provided by landlords about tenants

When a landlord enters a tenant's data, the landlord acts as the controller of that data, and Dara processes it on the landlord's behalf to provide the Service. The landlord is responsible for obtaining the required lawful consents.

## Consent records

When you accept our terms and policies, we record the version of each document, the date and time, your IP address and browser type, as proof of consent. We keep this record for as long as the law requires, even after the account is deleted.

## How we use your data

To provide the Service, manage accounts and authenticate you via email code; to generate contracts, installments and invoices; to send Service-related notifications, welcome or reminder emails; for support; and for security, fraud prevention and legal compliance.

## Legal basis for processing

We process data on the basis of performing our contract with you, your consent, our legitimate interest in operating and securing the Service, or compliance with a legal obligation, in line with the PDPL.

## Sharing & disclosure

We do not sell your personal data. We may share it with service providers acting on our behalf under processing agreements, such as: our email provider (Resend), storage and hosting services, an SMS provider where applicable, and payment gateways. We do not store your full card number; the payment gateway holds it.

We may disclose data where legally required, to a competent government authority (such as ZATCA invoicing requirements), or to protect rights and safety.

## International transfers

We aim to host data within the Kingdom or with providers offering an adequate level of protection. Any transfer outside the Kingdom is carried out in line with PDPL safeguards.

## Data retention

We retain data for as long as you use the Service and as needed to fulfil the stated purposes or legal obligations (such as keeping invoice records). After that it is deleted or anonymised.

## Security

We apply reasonable technical and organisational controls to protect data, such as encryption in transit and access controls. No method of transmission or storage is entirely secure, but we work continually to protect your data.

## Your rights

Under the PDPL, you have the right to: access your data, request its correction, request its deletion, object to its processing, and withdraw your consent. To exercise these rights, email info@dara-sa.com.

## Account & data deletion

You may request deletion of your account and personal data at any time from within the app via [Settings → Delete account], or by emailing info@dara-sa.com. We will process your request within a reasonable period, retaining only what we are legally required to keep (such as invoice records).

## Children's privacy

The Service is intended for business use and for adults (18+), is not directed at children, and we do not knowingly collect data from anyone under 18.

## Mobile app permissions

The app may request permission to access the camera or photos to upload documents (such as payment evidence), and to send notifications about payments and maintenance requests. These permissions are used only for the stated purposes and can be managed from your device settings.

## Cookies & local storage

We use essential local storage (such as the session token and language preference) to operate the Service. On our website we use the Google Ads tag to measure our advertising (site visits and completed sign-ups). We do not send data about your properties, contracts or tenants through it, and you can block it in your browser settings.

## Changes to this policy

We may update this policy from time to time and publish each version with its number and effective date. If a change is material, we ask for your consent again.

## Contact

For any privacy questions or to exercise your rights, contact us at info@dara-sa.com.`,
  },
  {
    key: "refund", titleAr: "سياسة الاشتراكات والإلغاء والاسترداد", titleEn: "Subscription, Cancellation and Refund Policy", consentAt: ["signup", "purchase"],
    bodyAr: `توضّح هذه السياسة كيف تشترك في منصة دارا، وكيف تلغي اشتراكك، ومتى تسترد ما دفعته. تُشغّل المنصة شركة دعم التقنية (سجل تجاري 7053341751)، وتُعدّ هذه السياسة جزءاً من الشروط والأحكام العامة.

## الاشتراك ومدته

يبدأ الاشتراك من تاريخ تأكيد الدفع، ويستمر للمدة التي اخترتها: ثلاثة أشهر أو ستة أشهر أو سنة. يظهر السعر والمدة وتاريخ الانتهاء قبل الدفع وفي صفحة «الباقة والاشتراك».

تبدأ الحسابات الجديدة بفترة تجريبية مجانية تظهر مدتها عند التسجيل. لا نخصم أي مبلغ أثناءها، ولا تتحول إلى اشتراك مدفوع إلا إذا دفعت بنفسك.

## التجديد

إذا حفظت وسيلة دفع وكان التجديد التلقائي مفعّلاً، نجدد الاشتراك في نهاية مدته بسعر الباقة الساري وقت التجديد. يمكنك إيقاف التجديد التلقائي في أي وقت قبل موعده من صفحة «الباقة والاشتراك».

## إلغاء الاشتراك

يمكنك إيقاف التجديد في أي وقت. يستمر اشتراكك حتى نهاية المدة المدفوعة، ولا يُجدد بعدها. الإلغاء وحده لا يعني طلب استرداد؛ يُطلب الاسترداد من نفس الصفحة عبر «طلب استرداد».

## ضمان الاسترداد خلال 14 يوماً

إذا كان هذا أول اشتراك مدفوع لك في دارا، يمكنك طلب استرداد كامل مبلغه خلال 14 يوماً من تاريخ الدفع، حتى لو استخدمت المنصة خلال هذه المدة.

- يشمل الضمان كامل مبلغ الاشتراك المدفوع، بما فيه ضريبة القيمة المضافة إن وُجدت.
- يُقدَّم الطلب من صاحب الحساب عبر صفحة «الباقة والاشتراك»، ويُحتسب بتاريخ تقديمه.
- لا يشمل الضمان دفعات التجديد أو الاشتراكات اللاحقة، إلا في الحالات التي يوجبها النظام.

## ما لا يشمله الاسترداد

لا نسترد قيمة الخدمات الخارجية المدفوعة بصورة مستقلة عن الاشتراك إذا استُهلكت، مثل النقاط المستخدمة في الاستعلامات لدى الجهات الخارجية. أما النقاط غير المستخدمة فتخضع لسياسة النقاط والخدمات الإضافية.

لا يحدّ هذا الاستثناء من أي حق تمنحه لك الأنظمة المعمول بها في المملكة، ومنها حقك إذا لم تُقدَّم الخدمة أو قُدّمت بصورة مخالفة لما اتفقنا عليه.

## كيف نعيد المبلغ

نراجع الطلب ونبلغك بالنتيجة عبر البريد الإلكتروني. عند الموافقة نعيد المبلغ إلى وسيلة الدفع التي استخدمتها، أو بتحويل بنكي إذا دفعت بالتحويل، وذلك خلال 14 يوماً من الموافقة. قد يحتاج ظهور المبلغ في حسابك إلى أيام إضافية حسب البنك.

## أثر الاسترداد على حسابك

ينتهي الاشتراك عند الموافقة على الاسترداد، وتنتهي معه أي مدة مجانية مُنحت ضمن عرض ترويجي على نفس الدفعة. تبقى بياناتك محفوظة وفق سياسة الخصوصية، ويمكنك طلب نسخة منها أو حذفها.

## تغيير الباقة والأسعار

يمكنك تغيير باقتك من صفحة «الباقة والاشتراك»، ويظهر المبلغ المطلوب قبل التأكيد. إذا عدّلنا أسعار الباقات فلا يتأثر الاشتراك القائم حتى نهاية مدته، ويُطبق السعر الجديد عند التجديد بعد إشعارك.

## التواصل

لأي استفسار عن الاشتراك أو الاسترداد، تواصل معنا على info@dara-sa.com.`,
    bodyEn: `This policy explains how you subscribe to Dara, how you cancel, and when you get your money back. The platform is operated by Daam Altiqnia Company (Commercial Registration 7053341751). This policy is part of the General Terms and Conditions.

## Your subscription and its term

A subscription starts on the date your payment is confirmed and runs for the term you chose: three months, six months or one year. The price, the term and the end date are shown before you pay and on the "Plan & subscription" page.

New accounts start with a free trial whose length is shown at sign-up. We charge nothing during it, and it does not become a paid subscription unless you pay yourself.

## Renewal

If you saved a payment method and automatic renewal is on, we renew the subscription at the end of its term at the plan price in force on that day. You can turn automatic renewal off at any time before the renewal date from the "Plan & subscription" page.

## Cancelling

You can stop renewal at any time. Your subscription continues until the end of the paid term and is not renewed after that. Cancelling is not a refund request; ask for a refund on the same page with "Request a refund".

## 14-day money-back guarantee

If this is your first paid subscription to Dara, you can ask for a full refund within 14 days of the payment date, even if you used the platform during that time.

- The guarantee covers the full subscription amount you paid, including any value added tax.
- The account holder makes the request on the "Plan & subscription" page. The date you submit it is the date that counts.
- Renewals and later subscriptions are not covered, except where the law requires it.

## What is not refunded

We do not refund external services that are paid for separately from the subscription once they have been used, such as points spent on inquiries with outside providers. Unused points are covered by the Points and Additional Services Policy.

This exception does not limit any right given to you by the laws of the Kingdom, including your rights if the service was not provided or was not as agreed.

## How we return the money

We review the request and email you the result. Once it is approved, we return the amount to the payment method you used, or by bank transfer if you paid that way, within 14 days of approval. Your bank may need a few more days to show it.

## What happens to your account

The subscription ends when the refund is approved, together with any free period granted by a promotion on the same payment. Your data is kept in line with the Privacy Policy, and you can ask for a copy of it or for its deletion.

## Changing plans and prices

You can change your plan on the "Plan & subscription" page, where the amount due is shown before you confirm. If we change plan prices, your current subscription is not affected until its term ends. The new price applies at renewal, after we notify you.

## Contact

For questions about subscriptions or refunds, contact us at info@dara-sa.com.`,
  },
  {
    key: "points", titleAr: "سياسة النقاط والخدمات الإضافية", titleEn: "Points and Additional Services Policy", consentAt: ["points"],
    bodyAr: `تنظّم هذه السياسة شراء النقاط في منصة دارا واستخدامها، والخدمات الإضافية التي تُقدَّم خارج باقة الاشتراك. وهي جزء من الشروط والأحكام العامة.

## ما هي النقاط

النقاط رصيد مدفوع مسبقاً داخل حسابك في دارا، تستخدمه في الاستعلامات والتكاملات مع جهات خارجية مثل إيجار وناجز وواثق، حسب الخدمات المتاحة في المنصة وقت الاستخدام.

النقاط ليست نقوداً ولا محفظة إلكترونية ولا وسيلة ادخار. لا يمكن تحويلها إلى حساب آخر، ولا استبدالها بنقد إلا في حالات الاسترداد الموضحة أدناه.

## شراء النقاط

تظهر حزم النقاط المتاحة وأسعارها في صفحة «النقاط». يُضاف الرصيد إلى حسابك بعد تأكيد الدفع، وتصلك فاتورة بالمبلغ.

## تكلفة الخدمات

لكل خدمة تكلفة بالنقاط تظهر لك قبل تأكيد استخدامها، ولا نخصم شيئاً دون تأكيدك. قد نعدّل تكلفة الخدمات أو نضيف خدمات أو نوقفها مستقبلاً، وتُطبق التكلفة المعروضة لك وقت التأكيد.

## متى تُخصم النقاط

نحجز تكلفة الخدمة عند تأكيدك، ثم نخصمها نهائياً عندما يصل الرد من مزود الخدمة.

- إذا فشل الاستعلام لسبب تقني، من جهتنا أو من جهة المزود، تعود النقاط كاملة إلى رصيدك.
- إذا نفّذ المزود الاستعلام واحتسبه، تُخصم النقاط حتى لو كانت النتيجة لا تطابق ما توقعته، كأن يكون السجل باسم طرف آخر.

## صلاحية النقاط

تظهر صلاحية النقاط عند الشراء وفي صفحة «النقاط». نستخدم النقاط الأقرب انتهاءً أولاً، وتسقط النقاط غير المستخدمة بعد انتهاء صلاحيتها.

## استرداد النقاط

يمكنك طلب استرداد قيمة النقاط غير المستخدمة خلال 14 يوماً من شرائها، ويُحسب المبلغ بنسبة المتبقي منها إلى سعر الحزمة. لا تُسترد قيمة النقاط المستخدمة، ولا النقاط الممنوحة مجاناً، مع مراعاة حقوقك النظامية.

## خدمات الجهات الخارجية

تأتي نتائج الاستعلامات من الجهات المزودة لها كما هي. نعرضها لك ولا نضمن اكتمالها أو توفر خدمة الجهة في كل وقت. وتلتزم بأن يكون لديك حق أو تفويض نظامي للاستعلام عن البيانات التي تطلبها.

## الميزات والخدمات المستقبلية

لا يعني اشتراكك حصولك تلقائياً على كل ميزة أو خدمة نطرحها مستقبلاً دون مقابل. قد نقدم ميزات جديدة برسوم مستقلة، أو ضمن باقات إضافية، أو بنظام النقاط. لا يمس ذلك المزايا المشمولة في اشتراكك القائم حتى نهاية مدته.

## التواصل

لأي استفسار عن النقاط أو الخدمات الإضافية، تواصل معنا على info@dara-sa.com.`,
    bodyEn: `This policy covers buying and using points in Dara, and additional services offered outside your subscription plan. It is part of the General Terms and Conditions.

## What points are

Points are prepaid credit inside your Dara account. You use them for inquiries and integrations with outside providers such as Ejar, Najiz and Wathq, depending on the services available on the platform at the time.

Points are not money, an electronic wallet or a means of saving. They cannot be transferred to another account, and cannot be exchanged for cash except for the refunds described below.

## Buying points

The available packs and their prices are shown on the "Points" page. The credit is added to your account once the payment is confirmed, and you receive an invoice.

## What a service costs

Each service has a cost in points that is shown before you confirm. We deduct nothing without your confirmation. We may change the cost of services, add services or stop them in future; the cost shown to you when you confirm is the one that applies.

## When points are deducted

We hold the cost of the service when you confirm, and deduct it for good when the provider answers.

- If the inquiry fails for a technical reason, on our side or the provider's, all the points return to your balance.
- If the provider carried out and counted the inquiry, the points are deducted even if the result is not what you expected, for example when the record belongs to another party.

## How long points last

The validity of points is shown when you buy them and on the "Points" page. We use the points that expire soonest first. Unused points lapse when their validity ends.

## Refunding points

You can ask for the value of unused points within 14 days of buying them. The amount is the unused share of the pack's price. Used points and points given free of charge are not refunded, subject to your statutory rights.

## Outside providers

Inquiry results come from the providers as they are. We show them to you and do not guarantee that they are complete or that a provider's service is always available. You must have a legal right or authorisation to look up the data you ask for.

## Future features and services

A subscription does not automatically include every feature or service we introduce later at no charge. We may offer new features for a separate fee, in additional plans, or for points. This does not affect the features included in your current subscription until its term ends.

## Contact

For questions about points or additional services, contact us at info@dara-sa.com.`,
  },
  {
    key: "promo", titleAr: "شروط وأحكام العروض الترويجية", titleEn: "Promotion Terms and Conditions", consentAt: ["promo"],
    bodyAr: `تنطبق هذه الشروط على العروض الترويجية التي تقدمها دارا، وأهمها عرض «اشترك سنة واحصل على السنة الثانية مجاناً». وهي جزء من الشروط والأحكام العامة، وتُقرأ مع سياسة الاشتراكات والإلغاء والاسترداد.

## عرض السنة الثانية المجانية

عند دفع اشتراك سنوي خلال مدة العرض، نضيف إلى اشتراكك 12 شهراً مجانية على نفس الباقة، فتصبح مدته 24 شهراً من تاريخ تأكيد الدفع. تظهر المدة وتاريخ الانتهاء قبل الدفع وفي صفحة «الباقة والاشتراك».

## من يستفيد من العرض

- العملاء الجدد الذين لم يسبق لهم دفع اشتراك في دارا، سواء بهذا الحساب أو بحساب مرتبط به أو بحساب آخر لنفس السجل التجاري.
- يُستخدم العرض مرة واحدة لكل عميل.
- تستفيد منه الحسابات التي لا تزال في الفترة التجريبية.
- يشمل العرض الباقات ومدد الاشتراك المبينة معه عند الدفع.

## مدة العرض

العرض مؤقت. تظهر مدته مع العرض إن كانت محددة، ويمكننا إيقافه أو تعديله للاشتراكات الجديدة في أي وقت. لا يؤثر ذلك على من أكمل الدفع أثناء سريان العرض.

## ما تشمله المدة المجانية

تشمل المدة المجانية مزايا الباقة التي اشتركت بها. ولا تشمل الخدمات المدفوعة بصورة مستقلة، مثل النقاط والاستعلامات الخارجية والإضافات على حدود الباقة، ولا الميزات المستقبلية التي نطرحها برسوم مستقلة.

## بعد انتهاء المدة

عند انتهاء 24 شهراً يُجدَّد الاشتراك بسعر الباقة الساري وقتها إذا كان التجديد التلقائي مفعّلاً، ويمكنك إيقافه في أي وقت قبل ذلك.

## الاسترداد

يسري ضمان الاسترداد على المبلغ المدفوع خلال 14 يوماً من تاريخ الدفع، حتى لو استخدمت المنصة. عند الاسترداد ينتهي الاشتراك كاملاً، بما فيه المدة المجانية. ولا تُصرف قيمة المدة المجانية نقداً، ولا تُستبدل أو تُنقل إلى حساب آخر.

## إساءة استخدام العرض

يحق لنا إلغاء المدة المجانية إذا حصل عليها العميل بمعلومات غير صحيحة، أو بإنشاء حسابات متعددة للاستفادة من العرض أكثر من مرة. نبلغ العميل بالسبب قبل الإلغاء، ويحتفظ بالمدة التي دفع قيمتها.

## التواصل

لأي استفسار عن العروض، تواصل معنا على info@dara-sa.com.`,
    bodyEn: `These terms apply to promotions offered by Dara, mainly "Subscribe for a year, get the second year free". They are part of the General Terms and Conditions and are read together with the Subscription, Cancellation and Refund Policy.

## The free second year

When you pay for a yearly subscription while the offer is running, we add 12 free months on the same plan, so your subscription runs for 24 months from the date the payment is confirmed. The term and the end date are shown before you pay and on the "Plan & subscription" page.

## Who can use it

- New customers who have never paid for a Dara subscription, with this account, an account linked to it, or another account of the same commercial registration.
- The offer can be used once per customer.
- Accounts still in their free trial can use it.
- The offer covers the plans and billing terms shown with it at checkout.

## How long the offer runs

The offer is temporary. Its end date is shown with it when one is set, and we may end or change it for new subscriptions at any time. This does not affect anyone who completed payment while it was running.

## What the free period includes

The free period includes the features of the plan you subscribed to. It does not include services paid for separately, such as points, external inquiries and add-ons to plan limits, or future features offered for a separate fee.

## When it ends

After the 24 months, the subscription renews at the plan price in force at that time if automatic renewal is on. You can turn it off at any time before then.

## Refunds

The money-back guarantee applies to the amount you paid for 14 days from the payment date, even if you used the platform. A refund ends the whole subscription, including the free period. The free period has no cash value and cannot be exchanged or moved to another account.

## Misuse

We may withdraw the free period if it was obtained with false information or by creating several accounts to use the offer more than once. We tell the customer why before we do so, and the period they paid for stays in place.

## Contact

For questions about promotions, contact us at info@dara-sa.com.`,
  },
];
