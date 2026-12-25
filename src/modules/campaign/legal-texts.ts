import type { LegalContext } from "@dara/database";

/**
 * Version 1 of each legal document, inserted once into an empty table
 * (campaign-seed.service.ts). From then on the admin console owns the text:
 * editing this file changes nothing on a database that already has them.
 *
 * Only the `points` document speaks of points: it stays hidden while points are
 * off (legal.ts), so no other text may refer to it.
 *
 * Format: blank-line separated paragraphs, `## ` headings, `- ` lists.
 */
export const LEGAL_V1: Array<{ key: string; titleAr: string; titleEn: string; consentAt: LegalContext[]; bodyAr: string; bodyEn: string }> = [
  {
    key: "terms", titleAr: "الشروط والأحكام العامة", titleEn: "General Terms and Conditions", consentAt: ["signup"],
    bodyAr: `تنظّم هذه الشروط والأحكام العامة ("الشروط") علاقتك بمنصة دارا، سواء دخلت إليها من الموقع (dara-sa.com و app.dara-sa.com) أو من تطبيق الجوال. تقدّم المنصة شركة دعم التقنية، سجل تجاري 7053341751، المملكة العربية السعودية ("دارا" أو "نحن").

نطلب موافقتك على هذه الشروط عند إنشاء الحساب، ونحفظ رقم النسخة التي وافقت عليها وتاريخ الموافقة ووقتها. إذا كنت لا توافق عليها، فنرجو عدم استخدام المنصة.

## 1. التعريفات

- المنصة: موقع دارا وبوابتها وتطبيقاتها وما يرتبط بها من خدمات وواجهات تقنية.
- العميل: الفرد أو المنشأة التي تنشئ حساباً في دارا أو تشترك في إحدى باقاتها.
- المستخدم: كل من يمنحه العميل صلاحية الدخول إلى حسابه، كالموظف أو الوكيل.
- المؤجر: مالك العقار أو من ينوب عنه نظاماً.
- المستأجر: من يستأجر وحدة ويستخدم خدمات المستأجر في دارا.
- بيانات العميل: كل ما يُدخل أو يُرفع إلى الحساب، أو يصل إليه عبر ربط طلبه العميل.
- الباقة: مجموعة المزايا وحدود الاستخدام التي اشترك فيها العميل.

## 2. ما تقدمه دارا

دارا برنامج سحابي يساعدك على تنظيم أعمالك العقارية، ومن ذلك الصكوك والعقارات والوحدات والعقود والدفعات والفواتير والصيانة والتقارير والإشعارات، بحسب باقتك.

دارا أداة تقنية فقط. نحن لا ندير العقارات نيابة عنك، ولا نعمل وسيطاً أو مسوقاً عقارياً، ولا نؤجر أو نستأجر، ما لم نتفق معك على ذلك في عقد مكتوب ومستقل.

## 3. علاقتنا بعقود الإيجار

العقود والاتفاقات التي تسجلها في المنصة قائمة بين أطرافها وحدهم. لسنا طرفاً في عقد الإيجار، ولا في علاقتك بالمؤجر أو المستأجر أو مقدم الخدمة، ولا في أي نزاع ينشأ بينكم.

يتحمل أطراف العقد مسؤولية صحة بياناته وشروطه وصلاحية توقيعه. وتسجيل عقد في دارا لا يعني أننا راجعناه أو أقررنا بصحته.

## 4. الربط مع إيجار والجهات الأخرى

قد نتيح ربطاً مع منصة إيجار أو مع جهات حكومية أو تجارية أخرى، بحسب ما هو متاح ومصرح به في حينه. دارا منصة مستقلة، ولا تمثل هذه الجهات ولا تتحدث باسمها.

تبقى شروط كل جهة سارية على استخدامك لخدماتها. وقد يتغير الربط أو يتوقف إذا غيّرت الجهة خدمتها أو متطلباتها.

## 5. الفواتير الإلكترونية والضريبة

تساعدك المنصة على إصدار فواتير وفق متطلبات هيئة الزكاة والضريبة والجمارك. ومع ذلك تبقى أنت المسؤول عن:

- صحة رقمك الضريبي وبيانات منشأتك.
- التسجيل لدى الجهات المختصة عند لزومه.
- اختيار المعالجة الضريبية الصحيحة لكل عملية.
- تقديم إقراراتك وحفظ مستنداتك للمدد النظامية.

## 6. إنشاء الحساب

يجب أن يكون عمرك 18 عاماً فأكثر، وأن تكون مؤهلاً نظاماً للتعاقد. وإذا أنشأت الحساب باسم منشأة، فأنت تقر بأن لديك صلاحية تمثيلها.

نعتمد على ما تقدمه من معلومات لتشغيل حسابك، لذلك يجب أن تكون صحيحة ومحدّثة. وقد نطلب ما يثبت هويتك أو صفتك.

## 7. حماية الحساب والمستخدمين

يتم الدخول برمز نرسله إليك، دون كلمة مرور. حافظ على بريدك وجوالك، ولا تشارك الرمز مع أحد.

أنت من يحدد من يدخل إلى حسابك وما يستطيع فعله. راجع صلاحيات موظفيك بانتظام، وألغِ دخول من انتهى عمله. وأبلغنا فوراً على info@dara-sa.com إذا لاحظت دخولاً لا تعرفه.

## 8. بيانات العميل

بياناتك ملكك، ولا ينقل استخدام المنصة ملكيتها إلينا. تمنحنا فقط الإذن اللازم لحفظها ومعالجتها كي نشغّل الخدمة ونحميها وننفذ ما تطلبه منها، وفق سياسة الخصوصية.

## 9. مسؤوليتك عن البيانات

أنت مسؤول عن صحة ما تدخله ومشروعيته. وإذا أدخلت بيانات أشخاص آخرين، كالمستأجرين والمؤجرين والموظفين والموردين، فيجب أن يكون لديك مسوغ نظامي لذلك، وأن تبلغهم بما يوجبه النظام.

## 10. حماية البيانات الشخصية

نعالج البيانات الشخصية وفق نظام حماية البيانات الشخصية في المملكة ولوائحه. وتوضح سياسة الخصوصية ما نجمعه وسببه ومدة حفظه ومع من نشاركه، وكيف تمارس حقوقك.

## 11. الرسائل التسويقية

موافقتك على هذه الشروط ليست موافقة على استقبال رسائل تسويقية. لا نرسلها إلا حيث يسمح النظام، ويمكنك إيقافها في أي وقت.

## 12. الاستخدام المقبول

استخدم المنصة فيما هو مشروع. ولا يجوز لك:

- إدخال بيانات أو مستندات مزورة أو مضللة.
- الدخول إلى حساب أو بيانات ليست لك، أو تجاوز صلاحياتك.
- تعطيل المنصة أو فحص ثغراتها دون إذن مكتوب منا، أو نشر برامج ضارة عبرها.
- إرسال رسائل مزعجة أو مخالفة من خلالها.
- الالتفاف على حدود باقتك، أو إعادة بيع المنصة أو نسخها.
- انتهاك خصوصية الآخرين أو حقوقهم.

## 13. الباقات وحدودها

تختلف الباقات في مزاياها وحدودها، كعدد المستخدمين والمؤجرين واستعلامات إيجار وأنواع التقارير. وتظهر تفاصيل كل باقة قبل الاشتراك. وعند بلوغ حد من حدود باقتك قد يتوقف إنشاء سجلات جديدة إلى أن ترقّيها أو تضيف إليها.

يشمل اشتراكك مزايا باقتك المعروضة وقت الاشتراك. وقد نقدم لاحقاً مزايا أو خدمات برسوم مستقلة، ونعرض تكلفتها عليك قبل استخدامها.

## 14. الرسوم والضريبة

تدفع رسوم الباقة التي اخترتها بحسب السعر المعروض عند الدفع، وتضاف ضريبة القيمة المضافة وأي رسوم نظامية حيث تنطبق.

قد نغير الأسعار مستقبلاً. ولا يؤثر ذلك على المدة التي دفعت قيمتها.

## 15. التجديد والإلغاء

يظهر لك قبل الدفع بداية اشتراكك ونهايته، وما إذا كان يتجدد تلقائياً. يمكنك إيقاف التجديد من صفحة «الباقة والاشتراك»، وتبقى مدتك المدفوعة سارية حتى نهايتها.

## 16. الاسترداد

يخضع الاسترداد لسياسة الاشتراكات والإلغاء والاسترداد، ومنها ضمان استرداد أول اشتراك خلال 14 يوماً. ولا تنتقص هذه الشروط من أي حق يقرره لك النظام.

## 17. خدمات الأطراف الأخرى

تعتمد بعض وظائف المنصة على مزودين آخرين، مثل الاستضافة والبريد والرسائل النصية والخرائط وبوابات الدفع والجهات الحكومية. وتخضع خدماتهم لشروطهم.

لا نتحمل مسؤولية توقف خدمة خارجة عن سيطرتنا المعقولة، لكننا نبذل جهدنا لتقليل أثره عليك.

## 18. التحصيل والمدفوعات

تساعدك أدوات الدفعات والتحصيل على المتابعة والتسجيل والتذكير. ونحن لا نضمن أن يسدد المستأجر، ولا موعد السداد، ولا نسبة إشغال أو عائداً بعينه.

## 19. دقة التقارير

تُبنى التقارير والحسابات على ما تدخله أو ما يصل من الجهات المرتبطة. راجع البيانات الأساسية قبل الاعتماد على أي تقرير في قرار مهم، وأبلغنا إذا لاحظت خطأ.

## 20. المزايا الآلية والذكاء الاصطناعي

قد تتضمن المنصة مزايا تلخص المعلومات أو تصنفها أو تقترح نصوصاً آلياً. هذه النتائج للمساعدة فقط وقد تخطئ، فراجعها قبل استخدامها في أمر مالي أو نظامي أو تعاقدي.

## 21. توفر الخدمة

نعمل على أن تبقى المنصة متاحة باستمرار، ولا نضمن عدم انقطاعها. وقد تتوقف للصيانة أو لتحديث أمني أو لعطل تقني أو لسبب خارج عن سيطرتنا. وإذا كان بيننا اتفاق مستوى خدمة، فتسري أحكامه عليك.

## 22. التحديثات

نطوّر المنصة باستمرار، وقد نغير شكلها أو طريقة عمل بعض وظائفها أو نستبدلها. وإذا كان التغيير يمس بصورة جوهرية ما اشتركت لأجله، نبلغك به ونتعامل معه وفق اتفاقنا والأنظمة.

## 23. النسخ الاحتياطي

نأخذ نسخاً احتياطية منتظمة لحماية استمرار الخدمة. ولا يغني ذلك عن احتفاظك بنسخ من المستندات التي يلزمك النظام بحفظها.

## 24. الملكية الفكرية

المنصة وبرمجياتها وتصاميمها واسم «دارا» وشعارها ملك لنا أو لمن رخّص لنا. ويمنحك اشتراكك حق استخدام محدوداً وغير حصري، لا يقبل النقل، طوال مدة الاشتراك.

## 25. اقتراحاتك

نرحب بملاحظاتك، ويجوز لنا الاستفادة من أفكارها في تطوير المنصة. ولا يشمل ذلك بياناتك أو معلوماتك السرية.

## 26. السرية

يحافظ كل طرف على ما يطلع عليه من معلومات سرية للطرف الآخر، ولا يستخدمها إلا لغرض الخدمة. ويستثنى من ذلك ما كان معلناً بطريقة مشروعة، أو ما يلزم الإفصاح عنه نظاماً.

## 27. أمن المعلومات

نطبق تدابير تقنية وتنظيمية تناسب طبيعة البيانات. ويقع عليك تأمين أجهزتك وبريدك وضبط صلاحيات مستخدميك.

## 28. إيقاف الحساب

يجوز لنا إيقاف الحساب أو تقييد بعض وظائفه في الحالات التالية:

- انتهاء الاشتراك أو عدم سداد رسوم مستحقة.
- مخالفة جوهرية لهذه الشروط.
- خطر أمني، أو استخدام غير مشروع، أو محاولة إضرار بالمنصة.
- طلب من جهة مختصة.

نبلغك بالسبب ونمنحك فرصة للمعالجة كلما أمكن ذلك.

## 29. إنهاء الاشتراك وبياناتك بعده

عند انتهاء علاقتنا نتعامل مع بياناتك وفق سياسة الخصوصية والمدد النظامية. وقد نحتفظ ببعض السجلات، كالفواتير، إذا ألزمنا النظام بذلك أو كان ضرورياً لحماية حق.

## 30. تصدير البيانات

يمكنك تصدير بياناتك بالصيغ المتاحة في المنصة. احصل على ما تحتاجه قبل إغلاق الحساب، وراسلنا إذا احتجت إلى مساعدة.

## 31. حدود المسؤولية

في الحدود التي يسمح بها النظام، لا نتحمل مسؤولية الخسارة الناتجة عن:

- بيانات غير صحيحة أُدخلت إلى الحساب.
- دخول غير مصرح به بسبب إهمال في حماية الحساب.
- قرار اتُّخذ دون التحقق من البيانات.
- تصرفات المؤجرين أو المستأجرين أو الموردين.
- توقف خدمة طرف آخر، أو ظرف قاهر.

ولا يستبعد هذا البند أو يقيد أي مسؤولية لا يجيز النظام استبعادها أو تقييدها.

## 32. لا نقدم استشارات مهنية

ما يظهر في المنصة من نماذج وتقارير وتنبيهات ليس استشارة قانونية أو ضريبية أو محاسبية أو مالية. استعن بمختص عندما يحتاج قرارك إلى ذلك.

## 33. الظروف القاهرة

لا يُسأل أي طرف عن تأخر أو تعذر سببه ظرف خارج عن سيطرته المعقولة، كالكوارث والقرارات الحكومية والانقطاعات العامة، وفق ما تقرره الأنظمة.

## 34. الإشعارات

نتواصل معك بشأن حسابك وفواتيرك وأمنه عبر البريد أو الجوال أو داخل المنصة. حدّث بيانات التواصل لتصلك هذه الإشعارات. وللسجلات والتعاملات الإلكترونية أثرها النظامي وفق أنظمة المملكة.

## 35. تعديل الشروط

قد نحدّث هذه الشروط. ننشر كل نسخة برقمها وتاريخ سريانها، وتبقى النسخ السابقة متاحة. وإذا كان التعديل جوهرياً، نطلب موافقتك من جديد قبل متابعة الاستخدام.

## 36. ترتيب الوثائق

إذا وقّعت معنا عقداً أو عرضاً خاصاً وتعارض مع هذه الشروط، يُقدَّم العقد أو العرض في موضوع التعارض. وتُقدَّم كذلك السياسة الخاصة بموضوع معين، كسياسة الاسترداد وشروط العروض، على هذه الشروط العامة فيه.

## 37. أحكام عامة

تأخرنا في المطالبة بحق لا يعني تنازلنا عنه. وإذا تعذر تطبيق بند من هذه الشروط نظاماً، تبقى بقية البنود سارية.

## 38. النظام المطبق والنزاعات

تخضع هذه الشروط لأنظمة المملكة العربية السعودية. نسعى أولاً إلى حل أي خلاف ودياً، وإلا فتنظر فيه الجهات القضائية المختصة في المملكة.

## 39. التواصل

لأي استفسار حول هذه الشروط: info@dara-sa.com.`,
    bodyEn: `These General Terms and Conditions (the "Terms") govern your relationship with the Dara platform, whether you reach it through the website (dara-sa.com and app.dara-sa.com) or the mobile app. The platform is provided by Daam Altiqnia Company, Commercial Registration 7053341751, Saudi Arabia ("Dara" or "we").

We ask you to accept these Terms when you create an account, and we record the version you accepted and the date and time. If you do not agree, please do not use the platform.

## 1. Definitions

- Platform: Dara's website, portal and apps, and the services and technical interfaces connected to them.
- Customer: the individual or business that opens a Dara account or subscribes to a plan.
- User: anyone the customer allows into the account, such as an employee or agent.
- Landlord: a property owner, or the person lawfully acting for them.
- Tenant: a person or business that rents a unit and uses Dara's tenant services.
- Customer data: everything entered or uploaded into the account, or received through a connection the customer asked for.
- Plan: the features and usage limits the customer subscribed to.

## 2. What Dara provides

Dara is cloud software that helps you organise your property work, including deeds, properties, units, contracts, installments, invoices, maintenance, reports and notifications, depending on your plan.

Dara is a technical tool only. We do not manage property for you, act as a broker or agent, or rent property in or out, unless we agree to it with you in a separate written contract.

## 3. Our position in leases

The contracts and agreements you record on the platform are between their parties alone. We are not a party to the lease, to your relationship with the landlord, tenant or service provider, or to any dispute between you.

The parties are responsible for a contract's details, terms and authority to sign. Recording a contract in Dara does not mean we have reviewed it or confirmed that it is valid.

## 4. Connections to Ejar and other bodies

We may offer a connection to Ejar or to other government or commercial services, depending on what is available and authorised at the time. Dara is independent and does not represent or speak for these bodies.

Each body's own terms apply to your use of its services. A connection may change or stop if that body changes its service or requirements.

## 5. E-invoicing and tax

The platform helps you issue invoices in line with the requirements of the Zakat, Tax and Customs Authority (ZATCA). You remain responsible for:

- Your tax number and business details being correct.
- Registering with the competent authorities where required.
- Choosing the right tax treatment for each transaction.
- Filing your returns and keeping your documents for the periods the law requires.

## 6. Creating an account

You must be 18 or older and legally able to enter into a contract. If you open an account for a business, you confirm that you are authorised to represent it.

We rely on the information you give us to run your account, so it must be correct and up to date. We may ask for proof of your identity or capacity.

## 7. Protecting the account and its users

You sign in with a code we send you, without a password. Keep your email and phone secure and do not share the code with anyone.

You decide who enters your account and what they can do. Review your staff's permissions regularly and remove anyone who has left. Tell us straight away at info@dara-sa.com if you notice access you do not recognise.

## 8. Customer data

Your data is yours, and using the platform does not transfer its ownership to us. You give us only the permission we need to store and process it so that we can run and protect the service and carry out what you ask of it, as set out in the Privacy Policy.

## 9. Your responsibility for data

You are responsible for the accuracy and lawfulness of what you enter. If you enter other people's data, such as tenants, landlords, employees or suppliers, you must have a lawful basis for it and give them the notices the law requires.

## 10. Personal data protection

We process personal data under the Kingdom's Personal Data Protection Law and its regulations. The Privacy Policy explains what we collect and why, how long we keep it, who we share it with, and how you can exercise your rights.

## 11. Marketing messages

Accepting these Terms is not consent to marketing messages. We send them only where the law allows, and you can stop them at any time.

## 12. Acceptable use

Use the platform for lawful purposes. You may not:

- Enter forged or misleading data or documents.
- Enter an account or data that is not yours, or go beyond your permissions.
- Disrupt the platform, test it for vulnerabilities without our written permission, or spread malware through it.
- Send unwanted or unlawful messages through it.
- Work around your plan's limits, or resell or copy the platform.
- Violate other people's privacy or rights.

## 13. Plans and limits

Plans differ in features and limits, such as the number of users and landlords, Ejar lookups and types of report. Each plan's details are shown before you subscribe. When you reach a limit, you may not be able to create new records until you upgrade or add to your plan.

Your subscription includes the features of your plan as shown when you subscribed. We may later offer features or services for a separate fee, and we show you the cost before you use them.

## 14. Fees and tax

You pay the fee for the plan you chose at the price shown at checkout. VAT and any other statutory charges are added where they apply.

We may change prices in future. This does not affect the term you have already paid for.

## 15. Renewal and cancellation

Before you pay we show when your subscription starts and ends, and whether it renews automatically. You can turn renewal off on the "Plan & subscription" page, and the term you paid for runs to its end.

## 16. Refunds

Refunds are covered by the Subscription, Cancellation and Refund Policy, including the 14-day money-back guarantee on a first subscription. These Terms do not take away any right the law gives you.

## 17. Other parties' services

Some functions rely on other providers, such as hosting, email, text messages, maps, payment gateways and government bodies. Their services are subject to their own terms.

We are not responsible for an outage outside our reasonable control, but we do what we can to reduce its effect on you.

## 18. Collection and payments

The installment and collection tools help you track, record and send reminders. We do not guarantee that a tenant will pay or when, or any occupancy rate or return.

## 19. Accuracy of reports

Reports and calculations are built on what you enter or what connected services send. Check the underlying data before you rely on a report for an important decision, and tell us if you notice an error.

## 20. Automated and AI features

The platform may include features that summarise, classify or suggest text automatically. Their results are there to help and can be wrong, so review them before using them in a financial, legal or contractual matter.

## 21. Availability

We work to keep the platform available at all times but do not guarantee that it will never be interrupted. It may stop for maintenance, a security update, a technical fault or a reason outside our control. If we have a service level agreement with you, its terms apply.

## 22. Updates

We keep developing the platform and may change its look, how some functions work, or replace them. If a change materially affects what you subscribed for, we tell you and deal with it under our agreement and the law.

## 23. Backups

We take regular backups to protect continuity of the service. This does not replace keeping your own copies of documents the law requires you to retain.

## 24. Intellectual property

The platform, its software and designs, and the Dara name and logo belong to us or our licensors. Your subscription gives you a limited, non-exclusive, non-transferable right to use it for as long as the subscription runs.

## 25. Your suggestions

We welcome your feedback and may use its ideas to improve the platform. This does not include your data or your confidential information.

## 26. Confidentiality

Each party protects the confidential information it learns about the other and uses it only for the service. This does not cover information that is lawfully public or that the law requires to be disclosed.

## 27. Information security

We apply technical and organisational measures suited to the nature of the data. You are responsible for securing your devices and email and for managing your users' permissions.

## 28. Suspending an account

We may suspend an account or limit some of its functions in these cases:

- The subscription has ended or fees due are unpaid.
- A material breach of these Terms.
- A security risk, unlawful use, or an attempt to harm the platform.
- A request from a competent authority.

We tell you the reason and give you a chance to put it right whenever we can.

## 29. Ending the subscription, and your data afterwards

When our relationship ends we handle your data under the Privacy Policy and the periods the law sets. We may keep some records, such as invoices, where the law requires it or where it is needed to protect a right.

## 30. Exporting data

You can export your data in the formats the platform offers. Take what you need before closing the account, and write to us if you need help.

## 31. Limits of liability

To the extent the law allows, we are not liable for loss caused by:

- Incorrect data entered into the account.
- Unauthorised access resulting from failure to protect the account.
- A decision made without checking the data.
- The actions of landlords, tenants or suppliers.
- An outage of another party's service, or force majeure.

This section does not exclude or limit any liability that the law does not allow to be excluded or limited.

## 32. No professional advice

Templates, reports and alerts on the platform are not legal, tax, accounting or financial advice. Consult a specialist when your decision calls for one.

## 33. Force majeure

Neither party is liable for delay or failure caused by circumstances outside its reasonable control, such as disasters, government decisions and general outages, as the law provides.

## 34. Notices

We contact you about your account, its invoices and its security by email, by phone or inside the platform. Keep your contact details up to date so these notices reach you. Electronic records and transactions have legal effect under the laws of the Kingdom.

## 35. Changes to these Terms

We may update these Terms. We publish each version with its number and effective date, and earlier versions stay available. If a change is material, we ask for your consent again before you continue.

## 36. Order of documents

If you signed a contract or special offer with us that conflicts with these Terms, the contract or offer prevails on that point. A policy on a specific subject, such as the refund policy or the promotion terms, also prevails over these general Terms on that subject.

## 37. General

A delay in claiming a right does not mean we waive it. If a provision cannot be applied by law, the rest of these Terms stay in force.

## 38. Governing law and disputes

These Terms are governed by the laws of the Kingdom of Saudi Arabia. We first try to settle any disagreement amicably. Otherwise, the competent courts of the Kingdom decide it.

## 39. Contact

For any question about these Terms: info@dara-sa.com.`,
  },
  {
    key: "privacy", titleAr: "سياسة الخصوصية", titleEn: "Privacy Policy", consentAt: ["signup"],
    bodyAr: `تهمنا خصوصيتك. توضح هذه السياسة كيف تتعامل دارا مع البيانات الشخصية في موقعها (dara-sa.com و app.dara-sa.com) وتطبيق الجوال، وفق نظام حماية البيانات الشخصية في المملكة العربية السعودية ولوائحه التنفيذية.

تقدّم المنصة شركة دعم التقنية، سجل تجاري 7053341751. للتواصل بشأن الخصوصية: info@dara-sa.com.

## 1. ما الذي تشمله هذه السياسة

تشمل زوار الموقع، وأصحاب الحسابات وموظفيهم، والمؤجرين والمستأجرين، وكل من يراسلنا أو يطلب الدعم. وقد نعرض إشعاراً إضافياً عند استخدام خدمة لها طبيعة خاصة.

## 2. دورنا في معالجة البيانات

نكون جهة تحكم عندما نحدد نحن سبب المعالجة وطريقتها، كبيانات حسابك واشتراكك وفواتيره وطلبات الدعم وأمن المنصة.

ونكون جهة معالجة عندما يدخل عميلنا بيانات أشخاص آخرين لإدارة أعماله، كبيانات المستأجرين والمؤجرين والموظفين والموردين. نعالجها حينها نيابة عنه ووفق تعليماته، وهو المسؤول عن وجود مسوغ نظامي لجمعها.

## 3. البيانات التي نعالجها

يعتمد ذلك على ما تستخدمه من المنصة، وقد يشمل:

- بيانات الحساب والتواصل: الاسم ورقم الجوال والبريد الإلكتروني ونوع الحساب ورموز الدخول لمرة واحدة.
- بيانات الهوية والمنشأة: رقم الهوية أو الإقامة والسجل التجاري والرقم الضريبي والعنوان الوطني.
- بيانات العقارات: الصكوك والعقارات والوحدات ومواقعها وصورها.
- بيانات العقود: أطراف العقد ومدته وقيمته ودفعاته ومرفقاته.
- البيانات المالية: الفواتير والسندات والمدفوعات والمصروفات وأرقام الآيبان.
- بيانات الدفع: نتيجة العملية ومرجعها. تعالج بوابة الدفع بيانات البطاقة، ولا نحفظ رقمها الكامل ولا رمز التحقق.
- بيانات الدعم: رسائلك وطلباتك ومرفقاتها.
- البيانات التقنية: عنوان IP ونوع الجهاز والمتصفح وسجلات الدخول والاستخدام والأخطاء.
- بيانات الربط: ما يلزم لتنفيذ ربط طلبته، مثل بيانات عقدك من منصة إيجار.

## 4. من أين نحصل عليها

- منك مباشرة.
- من العميل أو المنشأة التي أضافت بياناتك إلى حسابها.
- من الجهات التي طلب العميل الربط معها.
- تلقائياً من جهازك عند استخدام المنصة، بالنسبة للبيانات التقنية.
- من مصادر أخرى يجيز النظام الجمع منها.

## 5. لماذا نعالجها

- إنشاء الحسابات والتحقق منها وإدارة الصلاحيات.
- تشغيل وظائف المنصة، من عقود ودفعات وفواتير وصيانة وتقارير.
- تنفيذ الربط الذي تطلبه.
- إرسال الإشعارات والتذكيرات المتعلقة بالخدمة.
- تقديم الدعم ومعالجة الأعطال.
- حماية الحسابات ومنع الاحتيال وإساءة الاستخدام.
- قياس أداء المنصة وتحسينها.
- الوفاء بالالتزامات النظامية وحماية الحقوق.
- التسويق، حيث يسمح النظام.

## 6. المسوغ النظامي

نعتمد في كل حالة على المسوغ المناسب لها: تنفيذ العقد معك أو ما تطلبه قبل إبرامه، أو موافقتك، أو التزام نظامي، أو مصلحة مشروعة لا تتعارض مع حقوقك، أو أي مسوغ آخر يقره النظام.

إذا سحبت موافقتك، لا يؤثر ذلك على ما تم قبل سحبها، ولا على معالجة تستند إلى مسوغ آخر.

## 7. إذا أضافتك منشأة تستخدم دارا

قد تجد بياناتك في دارا لأن المؤجر أو المكتب الذي تتعامل معه أضافها. راسل هذه الجهة أولاً لطلب الاطلاع على بياناتك أو تصحيحها أو حذفها، لأنها صاحبة القرار فيها. ونحن نساعدها على تنفيذ طلبك.

## 8. مع من نشارك البيانات

لا نبيع بياناتك الشخصية. ونشاركها بالقدر اللازم فقط مع:

- مزودي الاستضافة والتخزين والبنية التقنية.
- مزودي البريد الإلكتروني والرسائل النصية والإشعارات.
- بوابات الدفع.
- الجهات التي طلبت الربط معها، مثل منصة إيجار.
- الجهات الحكومية والقضائية عندما يلزمنا النظام، مثل متطلبات هيئة الزكاة والضريبة والجمارك.
- من تطلب أنت مشاركتها معه، كالمستأجر الذي ترسل إليه فاتورته.

يلتزم مزودونا بحماية البيانات وباستخدامها للغرض المحدد لهم وحده.

## 9. مكان حفظ البيانات

نسعى إلى حفظ البيانات داخل المملكة أو لدى مزودين يوفرون مستوى حماية ملائماً. وإذا تطلبت خدمة نقل بيانات إلى خارج المملكة أو معالجتها فيه، فيتم ذلك وفق ضوابط نظام حماية البيانات الشخصية.

## 10. مدة الاحتفاظ

نحتفظ بالبيانات ما دمت تستخدم الخدمة، ثم للمدة اللازمة للغرض الذي جمعت لأجله أو التي يفرضها النظام، كسجلات الفواتير. بعد ذلك نحذفها أو نزيل ما يدل على صاحبها.

## 11. حماية البيانات

نطبق تدابير تقنية وتنظيمية، منها تشفير البيانات أثناء النقل، وضبط الصلاحيات، وتسجيل عمليات الدخول، والنسخ الاحتياطي، وتحديث الأنظمة. ولا توجد وسيلة خالية تماماً من المخاطر، لذلك نراجع هذه التدابير ونحسنها.

## 12. إذا وقع حادث

إذا علمنا بحادث يمس بيانات شخصية، نعمل على احتوائه ومعالجة أثره، ونبلغ الجهة المختصة والمتأثرين حيث يوجب النظام ذلك وخلال المدد المحددة.

## 13. حقوقك

لك وفق النظام أن:

- تعرف سبب جمع بياناتك ومسوغه.
- تطلع على بياناتك وتطلب نسخة منها.
- تطلب تصحيحها أو تحديثها.
- تطلب حذفها عندما تنتهي الحاجة إليها.
- تسحب موافقتك في أي وقت.

قد نحتفظ ببعض البيانات بعد طلب الحذف إذا ألزمنا النظام بذلك.

## 14. كيف تمارس حقوقك

راسلنا على info@dara-sa.com. وقد نطلب ما يثبت هويتك حمايةً لبياناتك، ونرد خلال المدة النظامية.

ويمكنك طلب حذف حسابك من داخل التطبيق عبر «الإعدادات» ثم «حذف الحساب».

## 15. سجل الموافقات

عند موافقتك على الشروط والسياسات نحفظ رقم نسخة كل وثيقة، وتاريخ الموافقة ووقتها، وعنوان IP ونوع المتصفح، لإثبات الموافقة. ونحتفظ بهذا السجل للمدة التي يستلزمها النظام حتى بعد حذف الحساب.

## 16. الرسائل التسويقية

لا نرسل رسائل تسويقية إلا بمسوغ نظامي، وبموافقتك حيث تلزم. ويمكنك إيقافها في أي وقت، ولا يشمل ذلك رسائل الخدمة كالفواتير ورموز الدخول.

## 17. ملفات الارتباط والتخزين المحلي

نحفظ في متصفحك ما يلزم لتشغيل المنصة، كجلسة الدخول وتفضيل اللغة. ونستخدم في موقعنا وسم Google Ads لقياس نتائج إعلاناتنا، كزيارة الموقع وإتمام التسجيل. لا نرسل عبره بيانات عقاراتك أو عقودك أو مستأجريك، ويمكنك منعه من إعدادات متصفحك.

## 18. أذونات تطبيق الجوال

قد يطلب التطبيق الوصول إلى الكاميرا أو الصور أو الملفات لرفع المستندات كإثبات السداد، وإذن الإشعارات لتنبيهك بالدفعات وطلبات الصيانة. ويمكنك تغيير هذه الأذونات من إعدادات جهازك.

## 19. البيانات الإحصائية

قد نستخدم بيانات مجمعة لا تدل على شخص بعينه لقياس أداء المنصة وتطويرها. ولا يمنحنا ذلك حق استخدام معلوماتك السرية لغرض آخر.

## 20. الذكاء الاصطناعي

إذا استخدمت ميزة آلية تعالج بيانات شخصية، فنعالجها لغرض تلك الميزة وضمن صلاحياتك. ولا نستخدم بياناتك الشخصية أو معلوماتك السرية لتدريب نماذج عامة لصالح أطراف أخرى.

## 21. الأطفال

المنصة موجهة لمن أتم 18 عاماً، ولا نجمع عن قصد بيانات حسابات لمن هم دون ذلك.

## 22. خدمات الأطراف الأخرى

عندما تنتقل من دارا إلى خدمة جهة أخرى، تنطبق سياسة خصوصية تلك الجهة. ننصحك بقراءتها.

## 23. تحديث السياسة

ننشر كل نسخة من هذه السياسة برقمها وتاريخ سريانها. وإذا كان التعديل جوهرياً، نبلغك به ونطلب موافقتك من جديد عند لزومها.

## 24. التواصل والشكاوى

للاستفسار أو الشكوى: شركة دعم التقنية، الرياض، المملكة العربية السعودية، info@dara-sa.com.

ويبقى لك حق تقديم شكوى إلى الجهة المختصة بحماية البيانات الشخصية في المملكة.`,
    bodyEn: `Your privacy matters to us. This policy explains how Dara handles personal data on its website (dara-sa.com and app.dara-sa.com) and mobile app, under the Personal Data Protection Law of the Kingdom of Saudi Arabia and its implementing regulations.

The platform is provided by Daam Altiqnia Company, Commercial Registration 7053341751. For privacy matters: info@dara-sa.com.

## 1. What this policy covers

It covers visitors to the website, account holders and their staff, landlords and tenants, and anyone who writes to us or asks for support. We may show an additional notice for a service of a special nature.

## 2. Our role in processing data

We are the controller when we decide why and how data is processed, such as your account, subscription and its invoices, support requests and platform security.

We are a processor when our customer enters other people's data to run their business, such as tenants, landlords, employees and suppliers. We then process it on the customer's behalf and instructions, and the customer is responsible for having a lawful basis to collect it.

## 3. The data we process

This depends on what you use on the platform, and may include:

- Account and contact data: name, mobile number, email, account type and one-time login codes.
- Identity and business data: national ID or Iqama number, commercial registration, tax number and national address.
- Property data: deeds, properties, units, their locations and photos.
- Contract data: the parties, term, value, installments and attachments.
- Financial data: invoices, vouchers, payments, expenses and IBANs.
- Payment data: the result and reference of a transaction. The payment gateway processes card details, and we do not store the full card number or the security code.
- Support data: your messages, requests and their attachments.
- Technical data: IP address, device and browser type, and login, usage and error logs.
- Connection data: what is needed to carry out a connection you asked for, such as your contract details from Ejar.

## 4. Where we get it

- Directly from you.
- From the customer or business that added your data to its account.
- From the bodies the customer asked us to connect to.
- Automatically from your device when you use the platform, for technical data.
- From other sources the law allows.

## 5. Why we process it

- To create and verify accounts and manage permissions.
- To run the platform's functions: contracts, installments, invoices, maintenance and reports.
- To carry out the connections you ask for.
- To send notifications and reminders about the service.
- To provide support and fix faults.
- To protect accounts and prevent fraud and misuse.
- To measure and improve the platform's performance.
- To meet legal obligations and protect rights.
- For marketing, where the law allows.

## 6. Legal basis

In each case we rely on the basis that fits it: performing our contract with you or acting on your request before one is made, your consent, a legal obligation, a legitimate interest that does not conflict with your rights, or another basis the law recognises.

If you withdraw your consent, this does not affect what was done before, or processing that rests on another basis.

## 7. If a business using Dara added you

Your data may be in Dara because the landlord or office you deal with added it. Write to them first to see, correct or delete it, because they decide what happens to it. We help them carry out your request.

## 8. Who we share data with

We do not sell your personal data. We share only what is needed with:

- Hosting, storage and infrastructure providers.
- Email, text message and notification providers.
- Payment gateways.
- The bodies you asked us to connect to, such as Ejar.
- Government and judicial bodies where the law requires it, such as ZATCA requirements.
- Those you ask us to share it with, such as a tenant you send an invoice to.

Our providers are bound to protect the data and to use it only for the purpose we set.

## 9. Where data is kept

We aim to keep data within the Kingdom or with providers offering an adequate level of protection. If a service requires data to be transferred or processed outside the Kingdom, this is done under the rules of the Personal Data Protection Law.

## 10. How long we keep it

We keep data for as long as you use the service, and then for the time needed for the purpose it was collected for or that the law requires, as with invoice records. After that we delete it or remove whatever identifies its owner.

## 11. Protecting data

We apply technical and organisational measures, including encryption in transit, access controls, login records, backups and system updates. No method is entirely free of risk, so we review and improve these measures.

## 12. If an incident happens

If we learn of an incident affecting personal data, we work to contain it and deal with its effects, and we notify the competent authority and those affected where the law requires it and within the set periods.

## 13. Your rights

Under the law, you may:

- Know why your data is collected and on what basis.
- See your data and ask for a copy.
- Ask for it to be corrected or updated.
- Ask for it to be deleted when it is no longer needed.
- Withdraw your consent at any time.

We may keep some data after a deletion request where the law requires it.

## 14. How to exercise your rights

Write to info@dara-sa.com. We may ask for proof of identity to protect your data, and we reply within the period the law sets.

You can also ask for your account to be deleted from inside the app under "Settings", then "Delete account".

## 15. Consent records

When you accept our terms and policies, we record the version of each document, the date and time, your IP address and browser type, as proof of consent. We keep this record for as long as the law requires, even after the account is deleted.

## 16. Marketing messages

We send marketing messages only on a lawful basis, and with your consent where it is required. You can stop them at any time. This does not include service messages such as invoices and login codes.

## 17. Cookies and local storage

We store in your browser what the platform needs to work, such as your session and language preference. On our website we use the Google Ads tag to measure our advertising, such as site visits and completed sign-ups. We do not send data about your properties, contracts or tenants through it, and you can block it in your browser settings.

## 18. Mobile app permissions

The app may ask for access to the camera, photos or files to upload documents such as payment evidence, and for permission to send notifications about installments and maintenance requests. You can change these permissions in your device settings.

## 19. Statistical data

We may use aggregated data that does not identify anyone to measure and develop the platform. This does not give us a right to use your confidential information for another purpose.

## 20. Artificial intelligence

If you use an automated feature that processes personal data, we process it for the purpose of that feature and within your permissions. We do not use your personal data or confidential information to train general models for other parties.

## 21. Children

The platform is for people aged 18 and over, and we do not knowingly collect account data from anyone younger.

## 22. Other parties' services

When you move from Dara to another party's service, that party's privacy policy applies. We recommend that you read it.

## 23. Updates to this policy

We publish each version of this policy with its number and effective date. If a change is material, we tell you and ask for your consent again where it is required.

## 24. Contact and complaints

For questions or complaints: Daam Altiqnia Company, Riyadh, Saudi Arabia, info@dara-sa.com.

You also keep the right to complain to the authority responsible for personal data protection in the Kingdom.`,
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

لا نسترد قيمة الخدمات الخارجية المدفوعة بصورة مستقلة عن الاشتراك إذا استُهلكت، مثل الاستعلامات المنفذة لدى الجهات الخارجية. وتخضع كل خدمة مدفوعة على حدة لشروطها المنشورة.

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

We do not refund external services that are paid for separately from the subscription once they have been used, such as inquiries carried out with outside providers. Each service paid for separately is covered by its own published terms.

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

تشمل المدة المجانية مزايا الباقة التي اشتركت بها. ولا تشمل الخدمات المدفوعة بصورة مستقلة، مثل الاستعلامات الخارجية والإضافات على حدود الباقة، ولا الميزات المستقبلية التي نطرحها برسوم مستقلة.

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

The free period includes the features of the plan you subscribed to. It does not include services paid for separately, such as external inquiries and add-ons to plan limits, or future features offered for a separate fee.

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
