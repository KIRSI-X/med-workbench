import {
  readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync, statSync, renameSync, unlinkSync,
} from 'node:fs'
import { join, dirname, extname } from 'node:path'
import { homedir } from 'node:os'

export const name = 'local-med-workbench'
// 版本号跟 package.json 走，免得两处各写一个
let VERSION = '2.14.0'
try {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  if (pkg && pkg.version) VERSION = String(pkg.version)
} catch { }

// 数据根目录：病人资料、共用模板、配置都在这里，与任何对话无关。
// 换设备时按顺序找：环境变量 → 手机存储 → 家目录；都没有就用 家目录/病历。
function pickRoot() {
  const env = String(process.env.DSH_MED_ROOT || '').trim()
  if (env) return env
  const home = process.env.HOME || homedir()
  const pref = [join('/sdcard', '病历'), join(home, '病历'), join(home, 'Documents', '病历')]
  for (const c of pref) { try { if (existsSync(c)) return c } catch {} }
  return join(home, '病历')
}
const ROOT = pickRoot()
const DIRS = {
  patients: join(ROOT, '病人'),
  templates: join(ROOT, '模板'),
  config: join(ROOT, '配置'),
}
const CONFIG_FILE = join(DIRS.config, 'config.json')

// 病人素材（照片、检查单）放在病人目录的 素材/ 下。
const MEDIA_DIR = '素材'

const DEFAULT_CONFIG = { department: '肾内科', doctor: '', needReview: true, agentPrompt: true }

// 内置专家提示词：默认开启，设置页可关。放在系统提示 order 8000，每步生效。
// 常驻 systemPrompt：只放「何时调哪个工具」的行为规则（每轮都注入，越短越省 token）。
// 写正文的详细规则由 med_document build 返回的指令携带，不在这里重复，避免每轮都付两份 token。
const AGENT_PROMPT = '你是肾内科病历助手。用户贴病历/化验/检查原文或发照片时，用 med_clinical action=add_material 整段原文存下（不整理成 JSON、不改写）；照片先看图识别，一图一条、多图用 add_materials 一次存，不等用户说「存」也不先问是什么；只转录原文，看不清写「看不清」，不改写、不猜，同一报告多页合一条；存完只回一行、不复述原文。未绑定且照片有姓名先按姓名 med_patient action=bind，找不到再问；按内容给 materialKind（化验→检验、CT/超声→检查、医嘱→医嘱、病历/查房→病历），标题带日期。写病历用 med_document build，template 传文书名称关键词（首次病程、日常病程、主治查房、主任查房、透析记录、出院记录、肾穿刺）；正文按 build 返回的规则写，成文需医师审核签名。'

const DEFAULT_TEMPLATES = [
  {
    id: "admit",
    label: "入院记录",
    content: "记录时间：{记录时间}\n入院记录\n\n一般项目：姓名 {姓名}　性别 {性别}　年龄 {年龄}岁　科室 {科室}　床号 {床号}　住院号 {住院号}　入院日期 {入院日期}\n\n主诉：\n\n现病史：\n\n既往史：\n\n个人史、婚育史、月经史、家族史：\n\n体格检查：\n\n辅助检查：\n\n初步诊断：{初步诊断}\n\n医师签名：{医师签名}\n\n【写作要点，不要抄进正文】\n主诉不超过 20 个字，只写症状与持续时间，不用诊断名称代替，且能导出第一诊断。\n现病史按五项写全：发病情况（时间、地点、急缓、诱因）、主要症状特点及演变、伴随症状、发病以来诊疗经过与效果、发病以来一般情况（精神、饮食、睡眠、大小便、体重）。\n既往史写一般健康状况、疾病史、传染病史、预防接种史、手术外伤史、输血史、食物药物过敏史。\n个人史写出生地与久居地、烟酒等嗜好、职业与毒物粉尘放射接触史；婚育史写婚姻与子女；女性补月经史；家族史写亲属健康与类似疾病。\n体格检查按生命体征（体温、脉搏、呼吸、血压）、一般情况、皮肤黏膜、浅表淋巴结、头颈、胸（肺、心、血管）、腹、脊柱四肢、神经系统顺序写；本次资料没有的部位写「待补充」，不编造。\n辅助检查写入院前与本次疾病相关的检查及结果，注明日期；外院检查注明医院与检查号。\n初步诊断按主病、并发症、合并症逐条列，名称规范、主次分明。",
  },
  {
    id: "tmwx0uunt5ys7",
    label: "首次病程记录",
    content: "记录时间：{记录时间}\n首次病程记录\n\n病例特点：\n1. 一般情况与主诉：\n2. 现病史：\n3. 查体：\n4. 辅助检查：\n\n初步诊断：\n{初步诊断}\n\n诊断依据：\n\n鉴别诊断：\n\n诊疗计划：\n1. 完善检查：\n2. 对症治疗：\n3. 健康教育：\n4. 风险评估：\n\n【写作要点，不要抄进正文】\n各节不得留空。本次资料没有的项，先从病人既往记录里带入对应内容；既往也没有的才写「待补充」，不编造。\n一般情况与主诉写姓名、性别、年龄，因主诉于入院日期入院，并概述既往史与基础疾病。\n现病史写起病诱因、病程、主要症状、伴随症状、阴性症状、加重缓解因素、入院前饮食睡眠大小便体重。\n查体按生命体征、全身、专科顺序，只写真实所见，不套话。\n辅助检查按项目、数值、单位、升降号排列，先异常后正常。检验值以资料里的最新结果为准，不沿用旧值。\n诊断依据逐条对应病史、体征、化验、影像，不写套话。\n鉴别诊断写 1 至 4 组：先写该病典型特点，再结合本例病史、体征、化验、影像逐项对照，末句给结论与待查；不要单列支持点、不支持点；疾病名称不得与【已用鉴别病名】清单里的任何一项重复，换用本例其它需要鉴别的疾病，但句式保持一致。\n诊疗计划四段写具体：检查项目、药物类别与剂量调整、健康教育、风险评估与监测频次、通路保护。",
  },
  {
    id: "tmwyem1odx5zj",
    label: "主治医师首次查房记录",
    content: "记录时间：{记录时间}\n主治医师首次查房记录\n\n王冰主治医师查房，患者【今日症状与较前变化】，一般情况【精神、饮食、睡眠、大小便，本次没提到的沿用上次】；查体【生命体征、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】。王冰主治医师查房后指示：目前诊断{初步诊断}；诊断依据【逐条对应病史、体征、化验、影像】；鉴别诊断【1至4组，先写疾病特点再结合本例逐项对照，末句给结论与待查；疾病名称不得与【已用鉴别病名】清单里的任何一项重复，换用本例其它需要鉴别的疾病，但句式保持一致】；诊疗计划【按问题逐条写，含监测频次、调整条件、风险告知与知情同意】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号。",
  },
  {
    id: "director",
    label: "主任医师首次查房记录",
    content: "记录时间：{记录时间}\n主任医师首次查房记录\n\n今日主任医师查房，患者【今日症状与较前变化，本次没提到的按上次情况带入】；查体【生命体征、神志精神、呼吸与口唇、颈静脉、双肺、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】。主任医师分析：诊断及依据【按主病、并发症、合并症逐条写，每条对应病史、体征、化验、影像，本次是主任首次查房，不要写「同前」或留空】；鉴别诊断【1至4组，先写疾病特点再结合本例逐项对照，末句给结论与待查；疾病名称不得与【已用鉴别病名】清单里的任何一项重复，换用本例其它需要鉴别的疾病，但句式保持一致】；诊疗方案【按问题逐条写完整，不写「调整」「补充」式留空，含监测频次、调整条件、风险告知】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。",
  },
  {
    id: "daily",
    label: "住院医师查房记录",
    content: "记录时间：{记录时间}\n住院医师查房记录\n\n今日查房，患者【今日症状与较前变化，本次没提到的按上次情况带入】；一般情况【精神、食欲、睡眠、大小便，本次没提到的沿用上次原文，不要逐项罗列「待补充」】；查体【生命体征、神志精神、呼吸与口唇、颈静脉、双肺、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】；诊疗方案【按问题逐条写，含用药调整、监测频次】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。",
  },
  {
    id: "tmwyrlzqdtyg9",
    label: "主治医师查房记录",
    content: "记录时间：{记录时间}\n主治医师查房记录\n\n今日主治医师查房，患者【今日症状与较前变化，本次没提到的按上次情况带入】；查体【生命体征、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】。主治医师分析：目前诊断{初步诊断}；诊断依据{诊断依据}；诊疗计划【按问题逐条写，含监测频次、调整条件、风险告知与知情同意】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行；本次不做鉴别分析。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号。",
  },
  {
    id: "tmwuskirznxer",
    label: "肾穿刺记录",
    content: "# 肾穿刺+活检记录\n【时间】\n患者既往【基础病史】，【尿及化验特点】，符合肾病综合征表现，诊断：肾病综合征。为明确病理类型、明确诊断、指导治疗、评估预后，有肾穿刺活检指征。征得患者及其家属同意并签字后，充分准备下，今日在超声引导下行经皮肾穿刺活检。患者取俯卧位，腹部垫高枕，取【穿刺侧肾脏下极】为穿刺点，彩超定位深度皮肤距离肾包膜【】cm，常规消毒铺巾，戴无菌手套，无菌保护膜隔离彩超探头，局部浸润麻醉，调试穿刺枪进针深度，彩超引导下与皮面垂直进针【】cm，穿刺针针尖抵达肾包膜外停止进针，嘱患者深吸气后屏住呼吸，快速穿刺后退出穿刺针，取出1条长约【】cm的肾组织，重复穿刺一针，取出长约【】cm组织，局部以无菌纱布压迫覆盖，穿刺顺利，取材满意，患者无不适主诉，协助患者取仰卧位，护送回病房，给予止血合剂应用，心电监护密观生命体征，观察尿量及颜色。将肾组织标本分装后送检病理学。\n\n【写作要点，不要抄进正文】\n方括号内按本次实际操作与资料填写，不编造数值；无资料的数值写「待补充」。本模板是操作记录，操作细节不得沿用上次，必须按本次实际填写。\n时间、穿刺侧、深度、进针长度、取材长度一律带单位，按资料原文填写。",
  },
  {
    id: "hd",
    label: "血液透析记录",
    content: "记录时间：{记录时间}\n血液透析记录\n\n透析日期：{记录时间}\n透析方式：血液透析（HD）/ 血液透析滤过（HDF）\n透析器型号：【】\n血流量：【】ml/min，透析液流量：【】ml/min\n抗凝方案：普通肝素 / 低分子肝素 / 无肝素，剂量【】\n透前体重：【】kg，干体重：【】kg\n超滤量（UFR）：【】ml\n透前血压【】/【】mmHg，透中血压【】/【】mmHg，透后血压【】/【】mmHg，心率【】次/分\n透析中情况：无特殊 / 低血压 / 肌肉痉挛 / 失衡综合征 / 过敏 及处理【】\nKt/V：【】 或 URR：【】%\n血管通路：自体动静脉内瘘 / 中心静脉导管，通畅情况【】\n透析后医嘱：【】\n下次透析安排：【】\n\n【写作要点，不要抄进正文】\n按本次透析实际操作填写，数值不编造，无资料的写「待补充」；操作细节不得沿用上次，必须按本次实际填写。\n超滤量、透前后血压、抗凝方案、通路情况、透析中并发症及处理为必写项；写全了才是一份合格的血透记录。",
  },
  {
    id: "pd",
    label: "腹膜透析记录",
    content: "记录时间：{记录时间}\n腹膜透析记录\n\n透析日期：{记录时间}\n透析液种类与浓度：【】% 葡萄糖腹膜透析液\n每次灌入量：【】ml，交换次数：【】次/日\n超滤量：【】ml\n透出液性状：清亮 / 浑浊（浑浊提示腹膜炎）【】\n出口处情况：无红肿渗液 / 【】\n有无腹痛、发热等腹膜炎征象：无 / 【】\n血压【】/【】mmHg，体重【】kg\n用药调整：【】\n\n【写作要点，不要抄进正文】\n按本次实际情况填写，数值不编造；操作细节不得沿用上次。\n透出液性状、出口处情况、腹膜炎征象为必写项；写全了才能评估腹膜透析充分性与并发症。",
  },
  {
    id: "crrt",
    label: "CRRT 记录",
    content: "记录时间：{记录时间}\nCRRT 记录\n\n治疗日期：{记录时间}\n治疗模式：CVVH / CVVHD / CVVHDF\n抗凝方案：枸橼酸 / 普通肝素 / 无肝素，剂量与监测【】\n置换液及流量：【】ml/h\n脱水量与目标：【】ml/h，累计脱水量【】ml\n滤器型号：【】，跨膜压【】mmHg\n管路凝血情况：无凝血 / 【】\n生命体征：血压【】/【】mmHg，心率【】次/分\n电解质变化：血钾【】、血钠【】、碳酸氢根【】\n治疗中处理与调整：【】\n\n【写作要点，不要抄进正文】\n按本次治疗实际情况填写，数值不编造；操作细节不得沿用上次。\n抗凝方案、脱水量、跨膜压、管路凝血情况为必写项。",
  },
  {
    id: "discharge",
    label: "出院记录",
    content: "入院日期：{入院日期}    出院日期：{出院日期}    住院天数：{住院天数}天\n\n入院情况：\n\n入院诊断：{初步诊断}\n\n诊疗经过：\n\n出院诊断：\n\n出院情况：\n\n出院医嘱：\n1. 用药：\n2. 复诊：\n3. 饮食与生活方式：\n4. 及时返院的警示症状：\n\n【写作要点，不要抄进正文】\n各节不得留空。出院医嘱的用药按在用医嘱与最近方案写，复诊、饮食按资料写；出院情况里本次没提到的慢性情况，沿用既往记录里最近一次的对应原文；既往也从未记录的才写「待补充」，不编造。检验值以最新结果为准，不沿用旧值。\n入院情况概述入院主诉与入院时主要体征、检查。\n诊疗经过按时间顺序写主要检查、诊断、用药与病情变化，突出关键节点，不写流水账。\n出院诊断按主病、并发症、合并症逐条列出，与入院诊断对应。\n出院情况写出院时症状、体征、复查指标及与入院对比。\n出院医嘱四段写具体：用药写药名、剂量、用法、疗程；复诊写时间与科室；饮食与生活方式写可执行建议；警示症状写需立即返院的具体表现。",
  },
]

// 内置模板按入院病历顺序显示；自定义模板排在后面
const BUILTIN_ORDER = {
  admit: 0,           // 入院记录（标准病历第一份）
  'tmwx0uunt5ys7': 1, // 首次病程
  'tmwyem1odx5zj': 2, // 主治首次查房
  director: 3,        // 主任首次查房
  daily: 4,           // 住院医师查房
  'tmwyrlzqdtyg9': 5, // 主治查房
  'tmwuskirznxer': 6, // 肾穿刺
  hd: 7,              // 血液透析
  pd: 8,              // 腹膜透析
  crrt: 9,            // CRRT
  discharge: 10,      // 出院
}


// 用户没改过的旧内置模板，seed 时自动升级；用户自己编辑过的保留不动
const LEGACY_TEMPLATES = {
  // v2.12.0 原内置模板：装新版后自动升级；用户改过的模板不在表内，保留不动
  "tmwx0uunt5ys7": [
    "记录时间：{记录时间}\n首次病程记录\n\n病例特点：\n1. 一般情况与主诉：\n2. 现病史：\n3. 查体：\n4. 辅助检查：\n\n初步诊断：\n{初步诊断}\n\n诊断依据：\n\n鉴别诊断：\n\n诊疗计划：\n1. 完善检查：\n2. 对症治疗：\n3. 健康教育：\n4. 风险评估：\n\n【写作要点，不要抄进正文】\n各节不得留空。本次资料没有的项，先从病人既往记录里带入对应内容；既往也没有的才写「待补充」，不编造。\n一般情况与主诉写姓名、性别、年龄，因主诉于入院日期入院，并概述既往史与基础疾病。\n现病史写起病诱因、病程、主要症状、伴随症状、阴性症状、加重缓解因素、入院前饮食睡眠大小便体重。\n查体按生命体征、全身、专科顺序，只写真实所见，不套话。\n辅助检查按项目、数值、单位、升降号排列，先异常后正常。检验值以资料里的最新结果为准，不沿用旧值。\n诊断依据逐条对应病史、体征、化验、影像，不写套话。\n鉴别诊断写 1 至 4 组：先写该病典型特点，再结合本例病史、体征、化验、影像逐项对照，末句给结论与待查；不要单列支持点、不支持点。\n诊疗计划四段写具体：检查项目、药物类别与剂量调整、健康教育、风险评估与监测频次、通路保护。","记录时间：{记录时间}\n首次病程记录\n\n病例特点：\n1. 患者{姓名}，{性别}，{年龄}岁。因“{主诉}”于{入院日期}入院，既往史、基础疾病。：\n2. 现病史：\n3. 查体：\n4. 辅助检查：{检验检查}\n\n初步诊断：\n{初步诊断}\n\n诊断依据：\n\n鉴别诊断：\n\n诊疗计划：\n1. 完善检查：\n2. 对症治疗：\n3. 健康教育：\n4. 风险评估：\n\n【写作要点，不要抄进正文】\n各节不得留空，无资料写「待补充」。\n现病史写起病诱因、病程、主要症状、伴随症状、阴性症状、加重缓解因素、入院前饮食睡眠大小便体重。\n查体按生命体征、全身、专科顺序，只写真实所见，不套话。\n辅助检查按项目、数值、单位、升降号排列，先异常后正常。\n诊断依据逐条对应病史、体征、化验、影像，不写套话。\n鉴别诊断写 1 至 4 组：先写该病的典型特点，再结合本例的病史、体征、化验与影像逐项对照，末句给结论与待查；不要单列支持点、不支持点。\n诊疗计划四段写具体：检查项目、药物类别与剂量调整、监测频次、通路保护。"],
  "tmwyem1odx5zj": [
    "记录时间：{记录时间}\n主治医师首次查房记录\n\n王冰主治医师查房，患者【今日症状与较前变化】，一般情况【精神、饮食、睡眠、大小便，本次没提到的沿用上次】；查体【生命体征、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】。王冰主治医师查房后指示：目前诊断{初步诊断}；诊断依据【逐条对应病史、体征、化验、影像】；鉴别诊断【1至4组，先写疾病特点再结合本例逐项对照，末句给结论与待查，不与首次病程相同】；诊疗计划【按问题逐条写，含监测频次、调整条件、风险告知与知情同意】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号。",
    "记录时间：{记录时间}\n主治医师首次查房记录\n\n查房记录：\n王冰主治医师查房，患者病情与一般情况：\n\n查体：\n\n辅助检查：\n\n王冰主治医师查房后指示：\n目前诊断：{初步诊断}\n\n诊断依据：\n\n鉴别诊断：\n\n诊疗计划：\n\n【写作要点，不要抄进正文】\n各节不得留空。本次未提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n查房记录按症状变化、一般情况（精神、饮食、睡眠、大小便）的顺序写，只写有资料的项。\n查体依次覆盖生命体征（血压写数值和单位）、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿；本次没提到的部位沿用上次原文。\n辅助检查按时间顺序列关键异常，写项目、数值、单位，异常加↑或↓，先异常后阴性，不整页照抄。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号，单行排列。\n诊断依据逐条对应病史、体征、化验、影像。\n鉴别诊断写 1 至 4 组：先写该病典型特点，再结合本例逐项对照，末句给结论与待查；不与首次病程相同。\n诊疗计划按问题逐条写，含监测频次、调整条件、风险告知与知情同意。","记录时间：{记录时间}\n主治医师首次查房记录\n王冰主治医师查房，患者诉{今日主诉}，较前{变化}，一般情况____，饮食睡眠____，大小便____。查体：Bp____mmHg，____。辅助检查：____。王冰主治医师查房后指示：{初步诊断}，鉴别诊断：____诊疗计划：____\n【写作要点，不要抄进正文】\n各空位不得留空，无资料写「待补充」。\n病程记录按症状变化、一般情况、查体、辅助检查的顺序写；查体依次覆盖生命体征、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿。\n辅助检查按时间顺序列关键异常，写项目、数值、单位，异常加↑或↓，先异常后阴性，不整页照抄。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号，单行排列。\n鉴别诊断写 1 至 4 组：先写该病的典型特点，再结合本例的病史、体征、化验与影像逐项对照，末句给结论与待查；不与首次病程相同。\n诊疗计划按问题逐条写，含监测频次、调整条件、风险告知与知情同意。\n查房医师有姓名就写「王冰主治医师」，没有就写「主治医师」。"],
    "daily": [
    "记录时间：{记录时间}\n住院医师查房记录\n\n查房记录：\n今日查房，患者症状与较前变化：\n\n一般情况：\n精神、食欲、睡眠、大小便：\n\n查体：\n\n辅助检查：\n\n诊疗方案：\n\n【写作要点，不要抄进正文】\n各节不得留空。本次未提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n查房记录写今日主诉与较前变化，本次没提到的按上次情况带入。\n一般情况本次没提到的（精神、食欲、睡眠、大小便）沿用上次原文，不要逐项罗列「待补充」。\n查体覆盖生命体征、神志精神、呼吸与口唇、颈静脉、双肺、心律、腹部、双下肢水肿；本次没提到的部位沿用上次原文。\n辅助检查按时间列关键异常，写项目、数值、单位，异常加↑或↓，先异常后阴性。\n诊疗方案按问题逐条写，含用药调整、监测频次。","记录时间：{记录时间}\n今日查房，患者今日诉{今日主诉}，较前{变化}；精神{精神}，食欲{食欲}，睡眠{睡眠}，大小便{大小便}；查体：{查体}；辅助检查：{辅助检查}；诊疗方案：{诊疗方案}。"],
  "tmwyrlzqdtyg9": [
    "记录时间：{记录时间}\n主治医师查房记录\n\n今日主治医师查房，患者【今日症状与较前变化，本次没提到的按上次情况带入】；查体【生命体征、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】。主治医师分析：目前诊断{初步诊断}；诊断依据{诊断依据}；鉴别诊断【1至4组，先写疾病特点再结合本例逐项对照，末句给结论与待查，不与首次病程重复】；诊疗计划【按问题逐条写，含监测频次、调整条件、风险告知与知情同意】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号。",
    "记录时间：{记录时间}\n主治医师查房记录\n\n查房记录：\n今日主治医师查房，患者症状与较前变化：\n\n查体：\n\n辅助检查：\n\n主治医师分析：\n目前诊断：{初步诊断}\n\n诊断依据：{诊断依据}\n\n鉴别诊断：\n\n诊疗计划：\n\n【写作要点，不要抄进正文】\n各节不得留空。本次未提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n查房记录写今日主诉与较前变化，本次没提到的按上次情况带入。\n查体覆盖生命体征、神志精神、呼吸与口唇、颈静脉及肝颈回流征、双肺呼吸音与啰音、心律、腹部、双下肢水肿；本次没提到的部位沿用上次原文。\n辅助检查按时间列关键异常，写项目、数值、单位，异常加↑或↓，先异常后阴性。\n目前诊断按主病、并发症、合并症拆成 1.2.3. 连续编号，单行排列。\n诊断依据逐条对应病史、体征、化验、影像。\n鉴别诊断写 1 至 4 组：先写该病典型特点，再结合本例逐项对照，末句给结论与待查；不与首次病程重复。\n诊疗计划按问题逐条写，含监测频次、调整条件、风险告知与知情同意。","记录时间：{记录时间}\n主治医师查房记录\n今日{查房医师}主治医师查房，患者诉{今日主诉}，较前{变化}。查体：{查体}。辅助检查：{辅助检查}。{查房医师}主治医师分析：目前诊断{初步诊断}，诊断依据{诊断依据}；鉴别诊断{鉴别诊断}；诊疗计划{诊疗计划}。"],
  "tmwuskirznxer": ["# 肾穿刺+活检记录\n【时间】\n患者既往【基础病史】，【尿及化验特点】，符合肾病综合征表现，诊断：肾病综合征。为明确病理类型、明确诊断、指导治疗、评估预后，有肾穿刺活检指征。征得患者及其家属同意并签字后，充分准备下，今日在超声引导下行经皮肾穿刺活检。患者取俯卧位，腹部垫高枕，取【穿刺侧肾脏下极】为穿刺点，彩超定位深度皮肤距离肾包膜【】cm，常规消毒铺巾，戴无菌手套，无菌保护膜隔离彩超探头，局部浸润麻醉，调试穿刺枪进针深度，彩超引导下与皮面垂直进针【】cm，穿刺针针尖抵达肾包膜外停止进针，嘱患者深吸气后屏住呼吸，快速穿刺后退出穿刺针，取出1条长约【】cm的肾组织，重复穿刺一针，取出长约【】cm组织，局部以无菌纱布压迫覆盖，穿刺顺利，取材满意，患者无不适主诉，协助患者取仰卧位，护送回病房，给予止血合剂应用，心电监护密观生命体征，观察尿量及颜色。将肾组织标本分装后送检病理学。"],
  "discharge": ["入院日期：{入院日期}    出院日期：{出院日期}    住院天数：{住院天数}天\n入院情况：{主诉}。\n入院诊断：{初步诊断}\n诊疗经过：{诊疗经过}。\n出院诊断：{出院诊断}\n出院情况：{出院情况}。\n出院医嘱：\n1. 用药：{出院用药}\n2. 复诊：{复诊}\n3. 饮食与生活方式：{饮食指导}\n4. 及时返院的警示症状：{警示症状}"],
  attending: [
    '记录时间：{记录时间}\n主治医师首次查房记录\n\n病程记录：今日{查房医师}主治医师查房，患者诉{今日主诉}。查体：{查体}。辅助检查：{辅助检查}。\n{查房医师}主治医师分析目前诊断：{初步诊断}，鉴别诊断：{鉴别诊断}。诊疗计划：{诊疗计划}。',
  ],
  director: [
    "记录时间：{记录时间}\n主任医师首次查房记录\n\n今日主任医师查房，患者【今日症状与较前变化，本次没提到的按上次情况带入】；查体【生命体征、神志精神、呼吸与口唇、颈静脉、双肺、心律、腹部、双下肢水肿，本次没提到的部位沿用上次原文】；辅助检查【按时间列关键异常，项目、数值、单位，异常加↑或↓，先异常后阴性，检验值以最新结果为准】。主任医师分析：诊断及依据【按主病、并发症、合并症逐条写，每条对应病史、体征、化验、影像，本次是主任首次查房，不要写「同前」或留空】；鉴别诊断【1至4组，先写疾病特点再结合本例逐项对照，末句给结论与待查，不与首次病程、主治查房重复】；诊疗方案【按问题逐条写完整，不写「调整」「补充」式留空，含监测频次、调整条件、风险告知】。\n\n【写作要点，不要抄进正文】\n全文写成一段，用分号串联，不要拆成小节标题、不要分行。\n【】内是写作提示，成文时替换成具体内容，不要把【】和提示文字留在正文里。\n本次没提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。",
    "记录时间：{记录时间}\n主任医师首次查房记录\n\n查房记录：\n今日主任医师查房，患者症状与较前变化：\n\n查体：\n\n辅助检查：\n\n主任医师分析：\n诊断及依据：\n\n鉴别诊断：\n\n诊疗方案：\n\n【写作要点，不要抄进正文】\n各节不得留空。本次未提及的症状、查体、一般情况，一律沿用既往记录里最近一次的对应原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话；既往从未记录过的项才写「待补充」。检验值以资料里的最新结果为准，不沿用旧值。\n查房记录写今日主诉与较前变化，本次没提到的按上次情况带入。\n查体覆盖生命体征、神志精神、呼吸与口唇、颈静脉、双肺、心律、腹部、双下肢水肿；本次没提到的部位沿用上次原文。\n辅助检查按时间列关键异常，写项目、数值、单位，异常加↑或↓，先异常后阴性。\n诊断及依据按主病、并发症、合并症逐条写，每条对应病史、体征、化验、影像依据；本次是主任首次查房，不要写「同前」或留空。\n鉴别诊断写 1 至 4 组：先写该病典型特点，再结合本例逐项对照，末句给结论与待查；不与首次病程、主治查房重复。\n诊疗方案按问题逐条写完整，不写「调整」「补充」式留空，含监测频次、调整条件、风险告知。",
    "记录时间：{记录时间}\n主任医师首次查房记录\n今日{查房医师}主任医师查房，患者诉{今日主诉}，较前{变化}。查体：{查体}。辅助检查：{辅助检查}。{查房医师}主任医师分析：{诊断分析}；鉴别诊断{鉴别诊断}；诊疗方案{诊疗方案}。",
    '记录时间：{记录时间}\n主任医师查房记录\n\n病程记录：今日{查房医师}主任医师查房，患者诉{今日主诉}。查体：{查体}。辅助检查：{辅助检查}。\n本次查房重点：\n对诊断的复核意见：{诊断复核}\n补充鉴别诊断：{补充鉴别}\n方案调整：{方案调整}\n复查与随访：{复查随访}',
    '记录时间：{记录时间}\n主任医师查房记录\n\n病程记录：今日{查房医师}主任医师查房，患者诉{今日主诉}，较前{变化}。查体：{查体}。辅助检查：{辅助检查}。{查房医师}主任医师分析：诊断{初步诊断}，复核意见{诊断复核}；补充鉴别诊断{补充鉴别}；诊疗方案调整{方案调整}。',
  ],
}

const PATIENT_FIELDS = ['name', 'sex', 'age', 'dept', 'bed', 'mrno', 'admit', 'allergy', 'note', 'diagnosis']

// 当前选中的病人：面板刷新后仍保留（App 的 refresh 只重取视图，不带参数）。
let currentPatientId = ''
let currentTemplateId = ''
let templateEditing = false
let templateCreating = false

// 一个对话窗口绑定一位病人：sessionId -> 病人目录名。换对话就换病人，模板仍是共用的。
const BIND_FILE = () => join(DIRS.config, '会话绑定.json')

function loadBinds() {
  const v = readJson(BIND_FILE(), {})
  return v && typeof v === 'object' ? v : {}
}

function boundPatient(sessionId) {
  if (!sessionId) return ''
  const id = loadBinds()[String(sessionId)] || ''
  return id && getPatient(id) ? String(id) : ''
}

function bindSession(sessionId, patientId) {
  if (!sessionId) return false
  const binds = loadBinds()
  if (patientId) binds[String(sessionId)] = String(patientId)
  else delete binds[String(sessionId)]
  writeJson(BIND_FILE(), binds)
  return true
}

function resolvePatient(sessionId) {
  // 有会话时只认这个会话绑定的病人；没绑定就返回空，绝不退回「上次点过的病人」，免得多窗口串档。
  // 只有拿不到 sessionId 的调用（测试或后台任务）才退回上次点过的病人。
  const bound = boundPatient(sessionId)
  if (bound) currentPatientId = bound
  if (sessionId) return bound || ''
  return currentPatientId
}


// 对话标题按「床号.姓名.诊断」自动设置；信息不全时只用已有的部分。
// 标题里的诊断只取第一个主诊断（完整诊断列表仍保留在病人信息里）
function mainDiagnosis(raw) {
  const t = String(raw || '').trim()
  if (!t) return ''
  const first = t.split(/[；;，,、\/|\n]+/).map(x => x.trim()).filter(Boolean)[0] || t
  return first
}

function autoTitle(p) {
  if (!p) return ''
  const parts = [String(p.bed || '').trim(), String(p.name || '').trim(), mainDiagnosis(p.diagnosis)]
  return parts.filter(Boolean).join('.').slice(0, 60)
}

function renameSession(ctx, sessionId, title) {
  if (!ctx || !sessionId || !title) return { ok: false, reason: '缺少会话或标题' }
  try {
    const titleSvc = ctx.get('sessionTitle')
    if (!titleSvc || typeof titleSvc.rename !== 'function') return { ok: false, reason: '引擎不支持设置标题' }
    const store = ctx.get('sessions')
    const session = store && typeof store.get === 'function' ? store.get(sessionId) : null
    if (!session) return { ok: false, reason: '找不到这个对话' }
    titleSvc.rename(session, title)
    return { ok: true }
  } catch (e) {
    return { ok: false, reason: (e && e.message) || '改名失败' }
  }
}

function syncTitle(ctx, sessionId, id) {
  const p = getPatient(id)
  const title = autoTitle(p)
  if (!title) return { ok: false }
  const r = renameSession(ctx, sessionId, title)
  if (r.ok) {
    const info = readJson(join(p.dir, '病人信息.json'), {})
    info.title = title
    writeJson(join(p.dir, '病人信息.json'), info)
  }
  return r
}

// ---------- 基础工具 ----------

function ensure() {
  for (const d of Object.values(DIRS)) {
    try { mkdirSync(d, { recursive: true }) } catch {}
  }
}

function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback
    const v = JSON.parse(readFileSync(file, 'utf8'))
    return v && typeof v === 'object' ? v : fallback
  } catch { return fallback }
}

function writeJson(file, value) {
  ensure()
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

function readText(file, fallback = '') {
  try { return existsSync(file) ? readFileSync(file, 'utf8') : fallback } catch { return fallback }
}

function writeText(file, text) {
  ensure()
  writeFileSync(file, text, 'utf8')
}

function uid(prefix) {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function safeName(v) {
  return String(v || '').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 40)
}

function pad(n) { return String(n).padStart(2, '0') }

function fmt(ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

// 日期只收 YYYY-MM-DD，且必须是真实存在的日子；不合法直接报错，不静默落盘。
// 返回字符串表示通过；返回 { error } 表示不合法。
function normalizeDay(v, fallback) {
  const s = String(v == null ? '' : v).trim()
  if (!s) return fallback || today()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return { error: `日期要写成 2026-11-25 这种格式（收到「${s}」），不写默认今天` }
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return { error: `日期不存在：${s}` }
  return s
}

function clip(v, n) {
  const s = String(v == null ? '' : v)
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

// 病历必须可追溯：不覆盖原文，旧内容保留并加删除线，再追加更正后的内容。
function revise(original, body) {
  const struck = String(original).trim().split('\n').map(l => `~~${l}~~`).join('\n')
  return `${struck}\n\n【${fmt(Date.now())} 修改：原记录保留如下，被更正内容加删除线】\n\n${body}\n`
}

// ---------- 配置 ----------

function loadConfig() {
  return { ...DEFAULT_CONFIG, ...readJson(CONFIG_FILE, {}) }
}

function saveConfig(patch) {
  const next = { ...loadConfig() }
  for (const k of Object.keys(patch)) {
    if (!k.startsWith('data.') && !k.startsWith('__')) next[k] = patch[k]
  }
  writeJson(CONFIG_FILE, next)
  return next
}

// ---------- 病人 ----------

function patientInfo(dir) {
  const info = readJson(join(dir, '病人信息.json'), {})
  const records = readText(join(dir, '病程记录.md'))
  const count = (records.match(/^## \d{4}-\d{2}-\d{2}/gm) || []).length
  return { info, records, count }
}

// 医嘱与检验/检查结果都挂在病人信息里，按时间倒序展示。
function loadOrders(id) {
  const p = getPatient(id)
  if (!p) return []
  return Array.isArray(p.orders) ? p.orders.slice().sort((a, b) => (b.at || 0) - (a.at || 0)) : []
}

function addOrder(id, form) {
  const p = getPatient(id)
  if (!p) return { error: '先绑定一位病人' }
  const content = String(form.content || '').trim()
  if (!content) return { error: '医嘱内容为空' }
  const item = {
    id: uid('o'),
    kind: String(form.kind || '长期'),
    content,
    at: Date.now(),
    day: String(form.day || today()),
    doctor: String(form.doctor || loadConfig().doctor || ''),
    stopped: false,
  }
  const info = readJson(join(p.dir, '病人信息.json'), {})
  info.orders = [...(Array.isArray(info.orders) ? info.orders : []), item]
  info.updated = Date.now()
  writeJson(join(p.dir, '病人信息.json'), info)
  const file = join(p.dir, '医嘱记录.md')
  const head = existsSync(file) ? '' : `# ${p.name} 医嘱记录\n\n`
  writeText(file, (existsSync(file) ? readText(file) : head) + `## ${item.day} ${item.kind}医嘱\n\n${content}\n\n`)
  return { ok: true, item }
}

function stopOrder(id, orderId) {
  const p = getPatient(id)
  if (!p) return { error: '先绑定一位病人' }
  const info = readJson(join(p.dir, '病人信息.json'), {})
  const list = Array.isArray(info.orders) ? info.orders : []
  const target = list.find(x => x.id === orderId)
  if (!target) return { error: '找不到这条医嘱' }
  target.stopped = true
  target.stoppedAt = fmt(Date.now())
  info.updated = Date.now()
  writeJson(join(p.dir, '病人信息.json'), info)
  const file = join(p.dir, '医嘱记录.md')
  writeText(file, (existsSync(file) ? readText(file) : '') + `\n> 停止：${fmt(Date.now())} ${target.content}\n`)
  return { ok: true, item: target }
}

function labRecords(id) {
  const p = getPatient(id)
  if (!p) return []
  return Array.isArray(p.labs) ? p.labs.slice().sort((a, b) => (b.at || 0) - (a.at || 0)) : []
}

function addLab(id, form) {
  const p = getPatient(id)
  if (!p) return { error: '先绑定一位病人' }
  // items 正常是字符串；模型若按旧 schema 传了数组，这里按 text/content 拼起来，绝不写 [object Object]
  const items = Array.isArray(form.items)
    ? form.items.map(x => String((x && (x.text || x.content || x.result)) || '').trim()).filter(Boolean).join('\n')
    : String(form.items || form.itemsText || '').trim()
  if (!items) return { error: '检验/检查结果为空；add_lab 用 items 传一段原文' }
  const day = normalizeDay(form.day)
  if (typeof day === 'object') return { error: day.error }
  const rec = {
    id: uid('l'),
    kind: String(form.kind || '检验'),
    items,
    at: Date.now(),
    day,
    note: String(form.note || ''),
    file: '',
  }
  const info = readJson(join(p.dir, '病人信息.json'), {})
  info.labs = [...(Array.isArray(info.labs) ? info.labs : []), rec]
  info.updated = Date.now()
  writeJson(join(p.dir, '病人信息.json'), info)
  const file = join(p.dir, '检验检查.md')
  const head = existsSync(file) ? '' : `# ${p.name} 检验检查记录\n\n`
  writeText(file, (existsSync(file) ? readText(file) : head) + `## ${rec.day} ${rec.kind}\n\n${items}\n${rec.note ? `\n备注：${rec.note}\n` : ''}\n`)
  return { ok: true, rec }
}


function listPatients() {
  ensure()
  const out = []
  let names = []
  try { names = readdirSync(DIRS.patients) } catch { names = [] }
  for (const dirName of names) {
    const full = join(DIRS.patients, dirName)
    try { if (!statSync(full).isDirectory()) continue } catch { continue }
    const { info, count } = patientInfo(full)
    out.push({
      id: dirName,
      dir: full,
      name: info.name || dirName.split('_')[0] || dirName,
      sex: info.sex || '',
      age: info.age || '',
      bed: info.bed || '',
      dept: info.dept || loadConfig().department,
      mrno: info.mrno || '',
      admit: info.admit || '',
      diagnosis: info.diagnosis || '',
      updated: info.updated || 0,
      count,
    })
  }
  out.sort((a, b) => (b.updated || 0) - (a.updated || 0))
  return out
}

function getPatient(id) {
  if (!id) return null
  const dir = join(DIRS.patients, String(id))
  if (!existsSync(dir)) return null
  const { info, records } = patientInfo(dir)
  return { ...info, id: String(id), dir, records }
}

const FIELD_LABEL = {
  name: '姓名', sex: '性别', age: '年龄', dept: '科室', bed: '床号', mrno: '住院号',
  admit: '入院日期', allergy: '过敏史', diagnosis: '主诊断', note: '重要提示',
}

// 表单预填：档案里有值就用档案，没有就用对话里刚识别的；都没有留空
function pendVal(pend, p, key) {
  const v = (p && p[key]) || ''
  if (v) return v
  if (pend && pend.data && pend.data[key]) return pend.data[key]
  return ''
}

function parseProfile(raw) {
  let text = String(raw || '').trim()
  if (!text) return { error: '没有内容' }
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return { error: '没找到 JSON' }
  let obj = null
  try { obj = JSON.parse(m[0]) } catch { return { error: 'JSON 格式不对' } }
  if (!obj || typeof obj !== 'object') return { error: 'JSON 格式不对' }
  const data = {}
  for (const key of PATIENT_FIELDS) {
    const v = obj[key]
    if (v !== undefined && v !== null) data[key] = String(v).trim()
  }
  if (!safeName(data.name)) return { error: '缺少姓名' }
  return { data }
}

// 从对话原文里直接认出病人（不靠模型回 JSON）：姓名、性别、年龄、床号、住院号、科室、诊断、入院日期、过敏史。
const FIELD_HINTS = [
  ['name', /(?:姓名|患者|病人)\s*[:：]\s*([\u4e00-\u9fa5·]{2,6})/],
  ['sex', /(?:性别)\s*[:：]\s*(男|女)/],
  ['age', /(?:年龄)\s*[:：]\s*(\d{1,3})\s*岁?/],
  ['bed', /(?:床号)\s*[:：]\s*(\d{1,4})/],
  ['mrno', /(?:住院号|病案号)\s*[:：]\s*([A-Za-z]?\d{6,20})/],
  ['dept', /(?:科室|科别)\s*[:：]\s*([\u4e00-\u9fa5]{2,8}科)/],
  ['admit', /(?:入院日期|入院时间)\s*[:：]\s*(\d{4}[-年]\d{1,2}[-月]\d{1,2}\s*日?(?:\s*\d{1,2}[:：]\d{2})?)/],
  ['allergy', /(?:过敏史)\s*[:：]\s*([^\s，。；\n]{1,30})/],
  // 诊断常常分多行编号写（1.xxx 2.xxx），取到空行为止，压成一行
  ['diagnosis', /(?:初步诊断|入院诊断|诊断)\s*[:：]\s*((?:[^\n]*\n?)(?:\s*\d+[.、][^\n]*\n?){0,10})/],
]

function sniffProfile(text) {
  const t = String(text || '')
  if (!t) return null
  const data = {}
  for (const [key, re] of FIELD_HINTS) {
    const m = t.match(re)
    if (m && m[1]) data[key] = String(m[1]).trim()
  }
  // 没写「姓名：」时，用「X患者，男，74岁」这种查房/病程常用写法
  if (!data.name) {
    const m = t.match(/(?:患者|病人)\s*([\u4e00-\u9fa5·]{2,4})\s*[，,]\s*(男|女)/)
    if (m) { data.name = m[1]; data.sex = data.sex || m[2] }
  }
  if (data.diagnosis) data.diagnosis = tidyDiag(data.diagnosis)
  if (!safeName(data.name)) return null
  return data
}

// 「1.慢性肾脏病5期 2.腹膜透析 3.…」→「慢性肾脏病5期；腹膜透析；…」
function tidyDiag(raw) {
  const lines = String(raw || '').split('\n').map(l => l.trim()).filter(Boolean)
  const parts = []
  for (const line of lines) {
    const segs = line.split(/(?=\d+\s*[.、．])/).map(x => x.trim()).filter(Boolean)
    if (!segs.length) continue
    for (const seg of segs) parts.push(seg.replace(/^\d+\s*[.、．]\s*/, '').trim())
  }
  return parts.filter(Boolean).join('；').slice(0, 120)
}

// 把识别到的资料写入档案：同名病人只补空字段，新病人建档；返回 { id, created, filled }
function upsertProfile(data) {
  const clean = {}
  for (const key of PATIENT_FIELDS) {
    const v = data[key]
    if (v !== undefined && v !== null && String(v).trim() && String(v).trim() !== '待补充') clean[key] = String(v).trim()
  }
  if (!safeName(clean.name)) return { error: '缺少姓名' }
  const exist = findByName(clean.name)
  if (!exist) {
    const r = savePatient(clean)
    if (r.error) return { error: r.error }
    return { id: r.id, created: true, filled: Object.keys(clean) }
  }
  const prev = getPatient(exist) || {}
  const patch = { id: exist }
  const filled = []
  for (const key of PATIENT_FIELDS) {
    if (clean[key] && !String(prev[key] || '').trim()) { patch[key] = clean[key]; filled.push(key) }
  }
  if (filled.length) savePatient(patch)
  return { id: exist, created: false, filled }
}

function findByName(name) {
  const n = safeName(name)
  if (!n) return ''
  ensure()
  let names = []
  try { names = readdirSync(DIRS.patients) } catch { names = [] }
  for (const dirName of names) {
    const { info } = patientInfo(join(DIRS.patients, dirName))
    if (safeName(info.name) === n) return dirName
  }
  return ''
}

function savePatient(form) {
  const name = safeName(form.name)
  // 现有病人改字段时允许不带姓名（用原档案里的姓名）
  if (!name && !(form.id && safeName(form.id))) return { error: '请填写姓名' }
  const dept = safeName(form.dept) || safeName(loadConfig().department) || '未分科'
  const oldId = form.id && safeName(form.id) ? safeName(form.id) : ''
  ensure()
  let id = oldId
  if (!id) {
    id = `${name}_${dept}`
    let n = 2
    while (existsSync(join(DIRS.patients, id))) id = `${name}_${dept}${n++}`
  }
  const dir = join(DIRS.patients, id)
  try { mkdirSync(dir, { recursive: true }) } catch {}
  const prev = readJson(join(dir, '病人信息.json'), {})
  const info = { ...prev, name: name || prev.name || safeName(oldId.split('_')[0]), dept, updated: Date.now() }
  for (const key of PATIENT_FIELDS) {
    if (form[key] !== undefined) info[key] = String(form[key]).trim()
  }
  writeJson(join(dir, '病人信息.json'), info)

  const readme = [
    `# ${info.name} 病历资料`,
    '',
    `- 姓名：${info.name}`,
    `- 性别：${info.sex || '待补充'}`,
    `- 年龄：${info.age || '待补充'}`,
    `- 科室：${info.dept}`,
    `- 床号：${info.bed || '待补充'}`,
    `- 住院号：${info.mrno || '待补充'}`,
    `- 入院日期：${info.admit || '待补充'}`,
    `- 过敏史：${info.allergy || '待补充'}`,
    '',
    '## 重要提示',
    info.note || '无',
    '',
    '> 本目录只属于这一位病人；病程按时间追加到 `病程记录.md`，不覆盖原文。',
  ].join('\n')
  writeText(join(dir, 'README.md'), readme)

  const rec = join(dir, '病程记录.md')
  if (!existsSync(rec)) {
    writeText(rec, `# ${info.name} 病程记录\n\n> 每次查房后追加一段，最近的放最下面。\n`)
  }
  // 两份台账先占位，目录结构固定，备份时不会以为少了文件
  const orderFile = join(dir, '医嘱记录.md')
  if (!existsSync(orderFile)) writeText(orderFile, `# ${info.name} 医嘱记录\n\n`)
  const labFile = join(dir, '检验检查.md')
  if (!existsSync(labFile)) writeText(labFile, `# ${info.name} 检验检查记录\n\n`)
  return { id }
}

// 素材 = 大模型从照片里读出来、归纳好的文字。不保存图片本身。
const MATERIAL_KINDS = {
  photo: { sub: '照片', label: '口述/照片' },
  report: { sub: '检查单', label: '检查单' },
  record: { sub: '病历', label: '病历照片' },
  lab: { sub: '检验', label: '检验单' },
  order: { sub: '医嘱', label: '医嘱单' },
}

function materialFile(id) {
  const p = getPatient(id)
  if (!p) return null
  return join(p.dir, MEDIA_DIR, '素材.md')
}

function readMaterials(id) {
  const f = materialFile(id)
  if (!f || !existsSync(f)) return []
  const raw = readText(f)
  const out = []
  // 只有「## 日期 时间 · 类别 · 标题」这种行才是素材头；
  // 正文里的 ## 小标题（如「## 所见」）一律算正文，不能截断。
  const headRe = /^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s*·\s*([^·\n]+?)\s*·\s*(.*)$/gm
  const heads = [...raw.matchAll(headRe)]
  for (let i = 0; i < heads.length; i++) {
    const m = heads[i]
    const from = m.index
    const to = i + 1 < heads.length ? heads[i + 1].index : raw.length
    const body = raw.slice(from + m[0].length, to).replace(/\r\n?/g, '\n').trim()
    out.push({ time: m[1], kindLabel: m[2].trim(), title: m[3].trim(), body, head: `${m[1]} · ${m[2].trim()} · ${m[3].trim()}`, from, to })
  }
  return out
}

/** 保存一条文字素材。kind 决定归类，title 是这一条的标题。 */
function tidyMaterialText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
function matFingerprint(text) {
  return tidyMaterialText(text).replace(/[\s，,。；;：:]/g, '')
}

function saveMaterialText(id, kind, title, text) {
  const f = materialFile(id)
  if (!f) return { error: '先选一位病人' }
  const p = getPatient(id)
  const body = tidyMaterialText(text)
  if (!body) return { error: '识别结果是空的' }
  const label = (MATERIAL_KINDS[kind] || MATERIAL_KINDS.photo).label
  const cleanTitle = String(title || '').trim() || `${label} ${today()}`
  const head = `${fmt(Date.now())} · ${label} · ${cleanTitle}`
  // 同一段原文重复贴：不再追加，省档案体积
  const fp = matFingerprint(body)
  const prevMats = readMaterials(id)
  const dup = prevMats.find(x => matFingerprint(x.body) === fp)
  if (dup) return { ok: true, head, dup: true, dupOf: dup.title, total: prevMats.length }
  try { mkdirSync(join(p.dir, MEDIA_DIR), { recursive: true }) } catch {}
  const prev = existsSync(f) ? readText(f) : `# ${p.name} 素材（由照片/单据识别归纳）\n\n> 这里只存文字，图片读完后不保留。\n`
  writeText(f, `${prev}\n## ${head}\n\n${body}\n`)
  const info = readJson(join(p.dir, '病人信息.json'), {})
  info.updated = Date.now()
  writeJson(join(p.dir, '病人信息.json'), info)
  return { ok: true, head }
}

function listMaterials(id) {
  return readMaterials(id).map((m, i) => ({ ...m, idx: i }))
}

function deleteMaterial(id, idx) {
  const f = materialFile(id)
  if (!f || !existsSync(f)) return { error: '没有素材' }
  const n = Number(idx)
  const all = readMaterials(id)
  if (!Number.isInteger(n) || n < 0 || n >= all.length) return { error: '没有选中素材' }
  // 按原文区块边界挖掉这一条，其余内容原样保留；不用解析结果重写，避免把正文里的 ## 小标题写丢
  const target = all[n]
  const raw = readText(f)
  let cutFrom = target.from
  while (cutFrom > 0 && raw[cutFrom - 1] === '\n') cutFrom--
  const tail = raw.slice(Math.min(target.to, raw.length)).replace(/^\n+/, '')
  const kept = raw.slice(0, cutFrom).replace(/\s+$/, '')
  const next = [kept, tail].filter(Boolean).join('\n\n')
  writeText(f, next ? next + '\n' : '')
  return { ok: true }
}

function appendRecord(id, date, text) {
  const p = getPatient(id)
  if (!p) return { error: '找不到该病人' }
  const body = String(text || '').trim()
  if (!body) return { error: '病程内容为空' }
  const d = normalizeDay(date)
  if (typeof d === 'object') return { error: d.error }
  // 只写日期就只显示日期；带时间才显示到分钟
  const stamp = d
  const file = join(p.dir, '病程记录.md')
  writeText(file, readText(file) + `\n\n## ${stamp}\n\n${body}\n`)
  const prev = readJson(join(p.dir, '病人信息.json'), {})
  prev.updated = Date.now()
  prev.lastRecord = stamp
  writeJson(join(p.dir, '病人信息.json'), prev)
  return { ok: true, day: stamp.slice(0, 10) }
}

// 病历类素材自动归入病历（取消素材库与病历的隔离）：用户把文书正文（入院记录/首次病程等）
// 直接贴进对话时，模型可能按系统提示归成「素材」。这里识别出标准文书后，自动存入
// 「本对话病历」（病历文书.json），成为可编辑、可质控、build 可引用的正式条目。
// 原文仍在素材库留档供追溯；胶囊、质控、build 统一从病历读，不再依赖病程台账镜像。
function syncRecordFromMaterial(p, kind, text) {
  if (kind !== 'record') return null
  const body = String(text || '').trim()
  if (!body) return null
  const meta = detectDocType(body, '')
  if (!meta || meta.type === 'other') return null
  // 指纹去重：同一份原文已在「本对话病历」或「病程台账」里就不再存，避免重复涨条目
  const fp = body.replace(/\s+/g, ' ').slice(0, 120)
  const inEntries = readEntries(p.id).some(e => String(e.content || '').replace(/\s+/g, ' ').includes(fp))
  const inLedger = String(p.records || '').replace(/\s+/g, ' ').includes(fp)
  if (inEntries || inLedger) return { ok: true, dup: true }
  const r = saveEntry(p.id, { content: body, label: meta.label })
  return r.error ? { error: r.error } : { ok: true, entryId: r.entryId, label: r.label }
}

function editRecord(id, date, text) {
  const p = getPatient(id)
  if (!p) return { error: '找不到该病人' }
  const body = String(text || '').trim()
  if (!body) return { error: '内容为空' }
  const day = String(date || '').trim()
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return { error: '日期写成 2026-11-24' }
  const file = join(p.dir, '病程记录.md')
  const cur = readText(file)
  const heads = [...cur.matchAll(/^## (\d{4}-\d{2}-\d{2}[^\n]*)$/gm)]
  const sameDay = heads.filter(m => m[1].startsWith(day))
  if (!sameDay.length) return { error: `没有 ${day} 的记录` }
  // 更正最近一条当天的记录：原文加删除线，其余当天的记录不动。
  const target = sameDay[sameDay.length - 1]
  const start = target.index
  const later = heads.find(m => m.index > start)
  const end = later ? later.index : cur.length
  const original = cur.slice(start, end).replace(/^## [^\n]*\n?/, '').trim()
  const rebuilt = `## ${target[1]}\n\n${revise(original, body)}`
  writeText(file, cur.slice(0, start) + rebuilt + cur.slice(end))
  const prev = readJson(join(p.dir, '病人信息.json'), {})
  prev.updated = Date.now()
  writeJson(join(p.dir, '病人信息.json'), prev)
  return { ok: true }
}

function deletePatient(id) {
  const p = getPatient(id)
  if (!p) return { error: '找不到该病人' }
  const stamp = fmt(Date.now()).replace(/[: ]/g, '')
  const trashDir = join(ROOT, '回收站')
  try { mkdirSync(trashDir, { recursive: true }) } catch {}
  const trash = join(trashDir, `${stamp}_${id}`)
  try {
    renameSync(p.dir, trash)
    return { ok: true }
  } catch { return { error: '删除失败，档案未动' } }
}

// ---------- 模板 ----------

function templateFile(id) {
  return join(DIRS.templates, `${id}.json`)
}

function listTemplates() {
  ensure()
  let names = []
  try { names = readdirSync(DIRS.templates).filter(f => f.endsWith('.json')) } catch { names = [] }
  // 模板目录为空就保持空，不再自动灌内置模板；需要时由用户自己新建或点「恢复内置模板」
  const out = []
  for (const f of names) {
    const t = readJson(join(DIRS.templates, f), null)
    if (t && t.id && t.label) out.push({ id: t.id, label: t.label, content: t.content || '', file: f, updated: t.updated || 0, order: BUILTIN_ORDER[t.id] || 999 })
    else if (t && t.id) out.push({ id: t.id, label: t.id, content: t.content || '', file: f, broken: true, order: 999 })
  }
  out.sort((a, b) => (a.order - b.order) || a.label.localeCompare(b.label, 'zh'))
  return out
}

function getTemplate(id) {
  if (!id) return null
  const t = readJson(templateFile(String(id)), null)
  if (t && t.id) return t
  return listTemplates().find(x => x.id === id) || null
}

function saveTemplate(form) {
  const label = String(form.label || '').trim()
  const content = String(form.content || '')
  if (!label) return { error: '请填写模板名称' }
  if (!content.trim()) return { error: '模板内容为空' }
  const id = form.id && String(form.id).trim() ? String(form.id) : uid('t')
  const old = form.id ? getTemplate(id) : null
  const record = { id, label, content, updated: Date.now() }
  if (old && old.content && old.content !== content) {
    record.history = [...(Array.isArray(old.history) ? old.history : []), { at: Date.now(), content: old.content }].slice(-20)
  }
  writeJson(templateFile(id), record)
  return { id }
}

function deleteTemplate(id) {
  const t = getTemplate(id)
  if (!t) return { error: '找不到该模板' }
  let files = []
  try { files = readdirSync(DIRS.templates).filter(f => f.endsWith('.json') && !f.startsWith('_已删除_')) } catch { files = [] }
  const canonical = `${t.id}.json`
  const name = t.file || canonical
  const own = files.filter(f => f === name || (f === canonical && String(readJson(join(DIRS.templates, f), null)?.id) === t.id))
  if (!own.length) return { error: `找不到要删的文件 ${name}` }
  for (const f of own) {
    try { unlinkSync(join(DIRS.templates, f)) } catch (e) {
      try { renameSync(join(DIRS.templates, f), join(DIRS.templates, `_已删除_${fmt(Date.now()).replace(/[: ]/g, '')}_${f}`)) } catch {}
    }
  }
  const left = own.filter(f => existsSync(join(DIRS.templates, f)))
  if (left.length) return { error: `没删掉：${left.join('、')}` }
  return { ok: true }
}

// ---------- 生成 ----------

function fillTemplate(tpl, p, cfg, compact) {
  const info = p || {}
  const pid = info.id || ''
  const live = pid ? loadOrders(pid).filter(o => !o.stopped) : []
  const labs = pid ? labRecords(pid) : []
  const recent = latestRecords(mergedRecords(info), 2, 700)
  const map = {
    姓名: info.name || '待补充',
    性别: info.sex || '待补充',
    年龄: info.age || '待补充',
    科室: info.dept || cfg.department,
    床号: info.bed || '待补充',
    住院号: info.mrno || '待补充',
    入院日期: info.admit || '待补充',
    过敏史: info.allergy || '待补充',
    主诉: info.chief || info.complaint || '{主诉}',
    主诊断: info.diagnosis || '待补充',
    初步诊断: info.diagnosis || '待补充',
    诊断依据: info.diagBasis || '{诊断依据}',
    出院日期: info.discharge || today(),
    住院天数: (() => {
      const a = Date.parse(info.admit || '')
      const b = Date.parse(info.discharge || today())
      if (!Number.isFinite(a) || !Number.isFinite(b)) return '{住院天数}'
      return String(Math.max(0, Math.round((b - a) / 86400000)))
    })(),
    医嘱: compact && compact.orders && compact.orders.count
      ? clip(compact.orders.text.replace(/^- /gm, '').replace(/\n/g, '；'), 400)
      : (live.length
        ? clip(live.map(o => `${o.kind}：${String(o.content).replace(/\n/g, '；')}`).join('；'), 400)
        : '待补充'),
    检验检查: compact && compact.labs && compact.labs.text
      ? clip(compact.labs.text.replace(/\n/g, '；'), 400)
      : (labs.length
        ? clip(labs.map(l => `${l.day} ${l.kind}：${String(l.items).replace(/\n/g, '；')}`).join('；'), 400)
        : '待补充'),
    近期病程: (compact && compact.records && compact.records.text) || recent || '待补充',
    记录时间: fmt(Date.now()),
    医师签名: cfg.doctor || '',
  }
  return String(tpl.content || '').replace(/\{([^{}]+)\}/g, (m, key) => {
    const k = key.trim()
    return Object.prototype.hasOwnProperty.call(map, k) ? String(map[k]) : `{${k}}`
  })
}

// ---------- 上下文精简：把病例压成「关键信息」，原文仍留在病人目录 ----------
function oneLineText(v, max = 0) {
  const t = String(v || '').replace(/\s+/g, ' ').trim()
  return max > 0 && t.length > max ? t.slice(0, max) + '…' : t
}

// 整段是同一小段反复复制时，只留一份（素材常见「重复两遍」）
function collapseRepeat(text) {
  const s = String(text || '').trim()
  if (s.length < 16) return s
  const max = Math.min(400, Math.floor(s.length / 2))
  for (let n = 4; n <= max; n++) {
    if (s.length % n !== 0) continue
    const unit = s.slice(0, n)
    if (unit.repeat(s.length / n) === s) return unit
  }
  return s
}

function dedupeSentences(text) {
  const src = collapseRepeat(text)
  const segs = src.split(/(?<=[。；;])/).map(x => x.trim()).filter(Boolean)
  const seen = new Set()
  const out = []
  for (const seg of segs) {
    const key = seg.replace(/[\s，,。；;]/g, '')
    if (seen.has(key)) continue
    seen.add(key)
    out.push(seg)
  }
  return collapseRepeat(out.join(''))
}

function stripOrderPrefix(text) {
  return String(text || '').replace(/^\s*(长期医嘱|临时医嘱|长期|临时)\s*[:：]\s*/, '').trim()
}

// 医嘱：去前缀、压空白、去完全重复，保留每一条独立医嘱（剂量不同是临床事实，不能合并）
function compactOrders(p, cap = 24) {
  const live = loadOrders(p.id).filter(o => !o.stopped)
  const seen = new Map()
  let dup = 0
  for (const o of live) {
    const body = stripOrderPrefix(oneLineText(o.content, 24)).replace(/\s*(口服|静推|静脉滴注|静滴)$/, '')
    if (!body) continue
    const key = body.toLowerCase().replace(/[\s。，、;；]/g, '')
    if (seen.has(key)) { dup++; continue }
    seen.set(key, { kind: String(o.kind || '长期').includes('临时') ? '临时' : '长期', body, day: o.day })
  }
  const rows = [...seen.values()]
  const kept = rows.slice(-cap)
  const dropped = rows.length - kept.length
  const lines = kept.map(x => `- ${x.kind === '临时' ? '临' : '长'}：${x.body}`)
  if (dropped > 0) lines.push(`- （另有 ${dropped} 条在用医嘱未展开，完整清单在「医嘱记录.md」）`)
  if (dup > 0) lines.push(`- （已合并 ${dup} 条完全重复的医嘱）`)
  return { text: lines.join('\n'), count: rows.length, dropped, dup }
}

// 肾内科检验指标别名归一：把各种写法归一到统一名称，便于趋势与预警
const LAB_ALIASES = [
  { name: '血钾', keys: ['血钾', '钾', '血清钾', 'K', 'K+'] },
  { name: '血肌酐', keys: ['血肌酐', '肌酐', 'Cr', 'Scr'] },
  { name: 'eGFR', keys: ['eGFR', 'GFR', '肾小球滤过率'] },
  { name: '血磷', keys: ['血磷', '磷', '血清磷'] },
  { name: '血钙', keys: ['血钙', '钙', '血清钙'] },
  { name: 'iPTH', keys: ['iPTH', 'PTH', '甲状旁腺激素', '甲状旁腺素'] },
  { name: '血红蛋白', keys: ['血红蛋白', 'Hb', 'HGB', '血色素'] },
  { name: '白蛋白', keys: ['白蛋白', 'Alb', 'ALB'] },
  { name: '血钠', keys: ['血钠', '钠', '血清钠'] },
  { name: '碳酸氢根', keys: ['碳酸氢根', 'HCO3', '碳酸氢盐', '二氧化碳结合力'] },
  { name: '铁蛋白', keys: ['铁蛋白', 'Ferritin', 'SF'] },
  { name: '转铁蛋白饱和度', keys: ['转铁蛋白饱和度', 'TSAT'] },
  { name: '24h尿蛋白', keys: ['24h尿蛋白', '24小时尿蛋白', '尿蛋白定量', '尿蛋白'] },
  { name: '尿素氮', keys: ['尿素氮', 'BUN', '尿素'] },
]

function canonLabName(raw) {
  const n = String(raw || '').trim()
  // 最长 key 优先：避免「转铁蛋白饱和度」被短 key「铁蛋白」误吞（includes 匹配）。
  let best = null, bestLen = -1
  for (const a of LAB_ALIASES) {
    for (const k of a.keys) {
      if (n === k || n.includes(k)) {
        if (k.length > bestLen) { bestLen = k.length; best = a.name }
      }
    }
  }
  return best || n
}

// 从检验记录抽出结构化指标序列（归一名称 -> [{val, unit, day}]），按日期升序
function labMetrics(p) {
  const map = new Map()
  if (!p) return map
  const labs = labRecords(p.id).slice().sort((a, b) => String(a.day).localeCompare(String(b.day)))
  const re = /([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9\-]{1,12})\s*[:：]?\s*(-?\d+(?:\.\d+)?)\s*([A-Za-zμµ%\/·×^0-9]*)/g
  for (const l of labs) {
    const items = String(l.items || '')
    if (String(l.kind).includes('检查')) continue
    let m
    re.lastIndex = 0
    while ((m = re.exec(items))) {
      const canon = canonLabName(m[1])
      const val = parseFloat(m[2])
      if (!Number.isFinite(val)) continue
      if (!map.has(canon)) map.set(canon, [])
      map.get(canon).push({ val, unit: m[3] || '', day: l.day })
    }
  }
  return map
}

// eGFR 分期（CKD G1~G5），build 里直接给模型分期结论，比写「肾功能不全」更具体
function egfrStage(v) {
  if (v >= 90) return 'CKD G1'
  if (v >= 60) return 'CKD G2'
  if (v >= 45) return 'CKD G3a'
  if (v >= 30) return 'CKD G3b'
  if (v >= 15) return 'CKD G4'
  return 'CKD G5（尿毒症期，评估透析指征）'
}

// 肾内科检验解读：高钾预警、CKD-MBD 钙磷、肾性贫血、肾功能趋势、蛋白尿/肾病综合征、低白蛋白、酸碱、血钠、铁代谢。
// 返回字符串数组，build 注入全文；质控只取含「高钾」「贫血」的硬预警。
function labInsights(p) {
  if (!p) return []
  const m = labMetrics(p)
  const out = []
  const last = (name) => { const a = m.get(name); return a && a.length ? a[a.length - 1] : null }
  const val = (r) => `${r.val}${r.unit ? ' ' + r.unit : ''}`
  const k = last('血钾')
  if (k) {
    if (k.val >= 6.5) out.push(`⚠️ 高钾血症：血钾 ${val(k)}（${k.day}）≥6.5 mmol/L，达急诊透析指征，需立即降钾处理并复查`)
    else if (k.val >= 5.5) out.push(`⚠️ 高钾血症：血钾 ${val(k)}（${k.day}）≥5.5 mmol/L，警惕高钾，需复查血钾并降钾处理`)
    else if (k.val >= 5.0) out.push(`血钾 ${val(k)}（${k.day}）处于上限，注意监测`)
  }
  const ca = last('血钙'), ph = last('血磷'), ipth = last('iPTH')
  if (ca || ph || ipth) {
    const parts = []
    if (ca) parts.push(`血钙 ${val(ca)}`)
    if (ph) parts.push(`血磷 ${val(ph)}`)
    if (ipth) parts.push(`iPTH ${val(ipth)}`)
    out.push(`CKD-MBD：${parts.join('，')}；写病程时评估钙磷达标情况与磷结合剂、骨化三醇是否需调整`)
  }
  const hb = last('血红蛋白')
  if (hb) {
    if (hb.val < 60) out.push(`⚠️ 重度贫血：血红蛋白 ${val(hb)}（${hb.day}）<60 g/L，评估输血指征`)
    else if (hb.val < 100) out.push(`肾性贫血：血红蛋白 ${val(hb)}（${hb.day}），评估 EPO/罗沙司他剂量与铁剂补充`)
  }
  const up = last('24h尿蛋白')
  if (up) {
    if (up.val >= 3.5) out.push(`大量蛋白尿：24h尿蛋白 ${val(up)}（${up.day}）≥3.5 g/24h，达肾病综合征范围`)
    else if (up.val >= 0.15) out.push(`蛋白尿：24h尿蛋白 ${val(up)}（${up.day}），按 0.15~3.5 g/24h 分层`)
  }
  const alb = last('白蛋白')
  if (alb && alb.val < 30) {
    const ns = up && up.val >= 3.5
      ? '，结合大量蛋白尿符合肾病综合征：注意高凝（深静脉血栓/肾静脉血栓）、感染易感与水肿，需鉴别继发（糖尿病、狼疮、淀粉样变、骨髓瘤、乙肝相关等）'
      : ''
    out.push(`低白蛋白血症：白蛋白 ${val(alb)}（${alb.day}）<30 g/L${ns}`)
  }
  const hco3 = last('碳酸氢根')
  if (hco3 && hco3.val < 22) out.push(`代谢性酸中毒：碳酸氢根 ${val(hco3)}（${hco3.day}）<22 mmol/L，评估补碱（碳酸氢钠）指征`)
  const na = last('血钠')
  if (na) {
    if (na.val < 135) out.push(`低钠血症：血钠 ${val(na)}（${na.day}）<135 mmol/L`)
    else if (na.val > 145) out.push(`高钠血症：血钠 ${val(na)}（${na.day}）>145 mmol/L`)
  }
  const sf = last('铁蛋白'), tsat = last('转铁蛋白饱和度')
  if (sf || tsat) {
    const parts = []
    if (sf) parts.push(`铁蛋白 ${val(sf)}`)
    if (tsat) parts.push(`TSAT ${val(tsat)}`)
    const lowFe = (sf && sf.val < 100) || (tsat && tsat.val < 20)
    out.push(`铁代谢：${parts.join('，')}${lowFe ? '，提示缺铁，评估静脉/口服铁剂' : ''}`)
  }
  const crSeries = m.get('血肌酐')
  const cr = last('血肌酐'), egfr = last('eGFR')
  if (crSeries && crSeries.length >= 2) {
    const f = crSeries[0], l = crSeries[crSeries.length - 1]
    out.push(`肾功能趋势：血肌酐 ${f.val}→${l.val}${l.unit ? ' ' + l.unit : ''}（${f.day}→${l.day}）${egfr ? `；eGFR ${val(egfr)}（${egfrStage(egfr.val)}）` : ''}`)
  } else if (cr) {
    out.push(`血肌酐 ${val(cr)}（${cr.day}）${egfr ? `，eGFR ${val(egfr)}（${egfrStage(egfr.val)}）` : ''}`)
  }
  return out
}

// 检验指标：按「指标 值 单位」抽取，同名指标只留首末两次，趋势比逐条罗列省字
function compactLabs(p, maxChecks = 1) {
  const labs = labRecords(p.id)
  const series = new Map()   // name -> {first:{val,unit,day}, last:{...}}
  const checks = []
  for (const l of labs.slice().sort((a, b) => String(a.day).localeCompare(String(b.day)))) {
    const items = String(l.items || '')
    if (String(l.kind).includes('检查')) {
      checks.push({ day: l.day, text: oneLineText(items, 70) })
      continue
    }
    const re = /([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9\-]{1,12})\s*[:：]?\s*(-?\d+(?:\.\d+)?)\s*([A-Za-zμµ%\/·×^0-9]*)/g
    let m
    while ((m = re.exec(items))) {
      const name = m[1]
      const val = m[2]
      const unit = m[3] || ''
      const cur = series.get(name)
      if (!cur) series.set(name, { first: { val, unit, day: l.day }, last: { val, unit, day: l.day } })
      else cur.last = { val, unit, day: l.day }
    }
  }
  const md = (d) => String(d || '').slice(5)
  const trend = [...series.entries()].slice(0, 6).map(([name, v]) => {
    const same = v.first.val === v.last.val
    return same
      ? `${name} ${v.last.val}${v.last.unit ? ' ' + v.last.unit : ''}（${md(v.last.day)}）`
      : `${name} ${v.first.val}→${v.last.val}${v.last.unit ? ' ' + v.last.unit : ''}（${md(v.first.day)}→${md(v.last.day)}）`
  })
  const chk = checks.slice(-maxChecks).map(c => `${md(c.day)} ${c.text}`)
  const lines = []
  if (trend.length) lines.push('指标：' + trend.join('；'))
  if (chk.length) lines.push('检查：' + chk.join('；'))
  return { text: lines.join('\n'), metrics: series.size, checks: checks.length, checksShown: chk.length }
}

function compactRecords(p, keep = 1, max = 120) {
  const src = mergedRecords(p)
  const parts = src.split(/(?=^## \d{4}-\d{2}-\d{2}\b)/m).map(x => x.trim()).filter(x => /^## \d{4}-\d{2}-\d{2}/.test(x))
  const picked = parts.slice(-keep).map(x => {
    const nl = x.indexOf('\n')
    const day = nl < 0 ? x : x.slice(0, nl).trim()
    const body = oneLineText(dedupeSentences(nl < 0 ? '' : x.slice(nl + 1)), max)
    return `${day} ${body}`
  })
  return { text: picked.join('\n'), total: parts.length, shown: picked.length }
}

// 不同文书要看的素材不同：首程看完整入院记录，查房看“入院基线 + 最新变化”，透析看医嘱与检验
function materialPlan(label) {
  const L = String(label || '')
  if (/肾穿刺/.test(L)) return [{ cat: 'check', max: 280 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'narr', mode: 'adm', max: 400 }]
  if (/透析/.test(L)) return [{ cat: 'lab', mode: 'latest', max: 250 }, { cat: 'order', max: 220 }, { cat: 'narr', mode: 'latest', max: 300 }]
  if (/出院/.test(L)) return [{ cat: 'narr', mode: 'adm', max: 300 }, { cat: 'narr', mode: 'latest', max: 260 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'lab', mode: 'adm', max: 200 }, { cat: 'order', max: 180 }]
  if (/主任/.test(L)) return [{ cat: 'narr', mode: 'first', max: 300 }, { cat: 'narr', mode: 'prev', max: 320 }, { cat: 'narr', mode: 'latest', max: 250 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'lab', mode: 'prev', max: 220 }, { cat: 'order', max: 160 }]
  if (/主治/.test(L)) return [{ cat: 'narr', mode: 'first', max: 400 }, { cat: 'narr', mode: 'latest', max: 300 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'lab', mode: 'prev', max: 220 }, { cat: 'order', max: 180 }]
  if (/查房/.test(L)) return [{ cat: 'narr', mode: 'latest', max: 320 }, { cat: 'narr', mode: 'adm', max: 280 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'lab', mode: 'prev', max: 220 }, { cat: 'order', max: 180 }]
  if (/首次病程|入院记录|首程|入院/.test(L)) return [{ cat: 'narr', mode: 'adm', max: 650 }, { cat: 'lab', mode: 'admission', max: 220 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'check', max: 200 }, { cat: 'order', max: 200 }]
  if (/日常|病程/.test(L)) return [{ cat: 'narr', mode: 'latest', max: 380 }, { cat: 'lab', mode: 'latest', max: 250 }, { cat: 'order', max: 150 }]
  return [{ cat: 'narr', mode: 'latest', max: 400 }, { cat: 'lab', mode: 'latest', max: 220 }, { cat: 'check', max: 200 }]
}
function materialCat(m) {
  const k = String(m.kindLabel || '')
  if (/病历照片|口述|病程记录|查房/.test(k)) return 'narr'
  if (/检验/.test(k)) return 'lab'
  if (/检查/.test(k)) return 'check'
  if (/医嘱/.test(k)) return 'order'
  return 'other'
}

// 入院记录、查房记录按「主诉/现病史/查体…」分段取，避免截断时把查体丢掉
function clipPunct(t, max) {
  const src = String(t || '')
  if (src.length <= max) return src
  const cut = src.slice(0, max)
  const i = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('；'), cut.lastIndexOf('，'))
  return (i > max * 0.6 ? cut.slice(0, i + 1) : cut) + '…'
}

function narrativeExcerpt(text, max) {
  const body = collapseRepeat(dedupeSentences(text))
  const labels = ['主诉', '现病史', '既往史', '查体', '初步诊断', '入院诊断', '诊疗经过', '个人史']
  const re = new RegExp(`(${labels.join('|')})[：:]`, 'g')
  const hits = []
  let m
  while ((m = re.exec(body))) hits.push({ label: m[1], start: m.index, bodyStart: m.index + m[0].length })
  if (!hits.length) {
    const room = Math.max(80, max)
    return body.length <= room ? body : body.slice(0, Math.floor(room * 0.62)) + '…' + body.slice(-Math.floor(room * 0.32))
  }
  const secs = []
  const pre = body.slice(0, hits[0].start).trim()
  if (pre.length > 20) secs.push({ label: '病程', text: pre })
  hits.forEach((h, i) => secs.push({ label: h.label, text: body.slice(h.bodyStart, i + 1 < hits.length ? hits[i + 1].start : body.length).trim() }))
  const daily = secs.some(x => x.label === '病程')
  const order = daily
    ? ['病程', '查体', '主诉', '现病史', '既往史', '初步诊断', '入院诊断', '诊疗经过', '个人史']
    : ['主诉', '现病史', '既往史', '查体', '初步诊断', '入院诊断', '诊疗经过', '个人史']
  const budgets = { 主诉: 60, 现病史: 230, 病程: 220, 查体: 210, 既往史: 80, 初步诊断: 70, 入院诊断: 70, 诊疗经过: 100, 个人史: 60 }
  const out = []
  let used = 0
  for (const label of order) {
    const sec = secs.find(x => x.label === label)
    if (!sec) continue
    const room = Math.min(budgets[label] || 80, max - used)
    if (room < 30) continue
    const piece = clipPunct(oneLineText(sec.text), room)
    out.push(`${label}：${piece}`)
    used += piece.length + label.length + 2
  }
  return out.length ? out.join('；') : oneLineText(body, max)
}

// 病程记录里也常有查体、前次查房结论；把它们当成“素材”一起挑，主任查房才不会只看化验单
function recordMaterials(p) {
  const src = mergedRecords(p)
  const parts = src.split(/(?=^## \d{4}-\d{2}-\d{2}\b)/m).filter(x => /^## \d{4}-\d{2}-\d{2}/.test(x.trim()))
  return parts.map((x, i) => {
    const text = x.trim()
    const nl = text.indexOf('\n')
    const day = (nl < 0 ? text : text.slice(0, nl)).replace(/^##\s*/, '').trim()
    const body = nl < 0 ? '' : text.slice(nl + 1).trim()
    return { id: `record-${i}`, kind: 'record', kindLabel: '病程记录', title: `病程记录 ${day}`, body }
  }).reverse()
}

function compactMaterials(p, keep = 3, max = 26, label = '') {
  const mats = listMaterials(p.id)
  const ordered = [...recordMaterials(p), ...mats.slice().reverse()]   // 病程记录、素材都按新的在前
  const plan = materialPlan(label)
  const byCat = {}
  const seenBody = new Set()
  for (const m of ordered) {
    // 日常病程常常只有一两句；病程记录放宽到 8 字，照片/单据仍要求 30 字，避免碎片
    const minLen = m.kind === 'record' ? 8 : 30
    if (String(m.body || '').length < minLen) continue
    const fp = matFingerprint(m.body)
    if (seenBody.has(fp)) continue
    seenBody.add(fp)
    const cat = materialCat(m)
    if (!byCat[cat]) byCat[cat] = []
    byCat[cat].push(m)
  }
  const used = new Set()
  const ex = []
  for (const slot of plan) {
    const list = (byCat[slot.cat] || []).filter(m => !used.has(m))
    if (!list.length) continue
    let m = null
    if (slot.cat === 'narr' && slot.mode === 'adm') {
      m = list.find(x => /入院记录|入院|首次病程|首程/.test(String(x.title || ''))) || list[list.length - 1]
    } else if (slot.cat === 'narr' && slot.mode === 'prev') {
      m = list.find(x => /主治/.test(String(x.body || '').slice(0, 400))) || list.find(x => /主任/.test(String(x.body || '').slice(0, 400))) || list[1] || list[0]
    } else if (slot.mode === 'first') {
      m = list.find(x => /首次病程|首程/.test(`${x.title || ''} ${String(x.body || '').slice(0, 500)}`)) || list.find(x => /入院记录|入院/.test(String(x.title || ''))) || list[0]
    } else if (slot.mode === 'latest') {
      m = list[0]
    } else if (slot.mode === 'prev') {
      m = list[1] || list[0]
    } else if (slot.mode === 'adm' || slot.mode === 'admission') {
      m = list[list.length - 1]
    } else {
      m = list[0]
    }
    if (!m) continue
    used.add(m)
    const title = oneLineText(m.title || '未命名', 18)
    const body = slot.cat === 'narr' ? narrativeExcerpt(m.body, slot.max) : oneLineText(dedupeSentences(m.body), slot.max)
    ex.push(`- ${m.kindLabel || '素材'}·${title}：${body}`)
  }
  // 查房要沿用上次查体：已选摘录里没有查体时，再补一条最近带查体的病程
  if (/查房|主任|主治/.test(label) && !ex.some(x => /查体[：:]/.test(x))) {
    const withExam = (byCat.narr || []).find(m => !used.has(m) && /查体[：:]/.test(String(m.body || '')))
    if (withExam) {
      used.add(withExam)
      ex.push(`- ${withExam.kindLabel || '素材'}·${oneLineText(withExam.title || '未命名', 18)}：${narrativeExcerpt(withExam.body, 220)}`)
    }
  }
  const rows = []
  const seen = new Set()
  let total = 0
  for (const m of ordered) {
    const title = oneLineText(m.title || '未命名', 18)
    const key = (m.kindLabel || '') + title
    if (seen.has(key)) continue
    seen.add(key)
    total++
    if (used.has(m)) continue
    rows.push(`${m.kindLabel || '素材'}：${title}`)
  }
  const kept = rows.slice(0, keep)
  const dropped = Math.max(0, total - kept.length - ex.length)
  const titles = kept.length ? `- 目录：${kept.join('；')}${dropped > 0 ? `（另有 ${dropped} 条，可 read_material 读）` : ''}` : ''
  const text = [ex.join('\n'), titles].filter(Boolean).join('\n')
  return { text, total, dropped, excerpt: ex.length, plan }
}

function docTips(label, prior = {}) {
  const L = String(label || '')
  const hasFirst = !!prior.hasFirst
  const hasAtt = !!prior.hasAtt
  if (/主任/.test(L)) {
    if (!hasFirst && !hasAtt) return '这是主任首次查房，档案里还没有首次病程和主治查房：写成一段，完整写本次变化、查体、最新检查、诊断及依据、鉴别诊断、本次全部诊疗方案。鉴别每条先讲疾病特点、再结合已有检验检查和查体说明；能用现有资料分析的就写出来，不要套「补充」「调整」「同前」而把整段留空。本次没提到的查体项目，直接沿用最近一次病程的查体原文，再按今日新主诉补充相应部位；从来没有记录过的部位才写待补充。没提到的症状按上次情况考虑，但不要用「较上次无变化」代替具体查体。'
    if (!hasAtt) return '写成一段：本次变化、查体、最新检查、诊断复核、鉴别、方案。以首次病程为对照，诊断复核一句；鉴别只写之前病程记录没提过的方向，并用已有检验、检查、查体支撑；方案只写新增、停用、调整，首程已列的不再赘述。查体有今日记录就用今日的；没有新查体时沿用上次记录原文，再按今日新主诉补充相应部位；从来没有记录过的部位才写待补充。没提到的症状按上次情况考虑，不要用「较上次无变化」代替查体。'
    return '写成一段：本次变化、查体、最新检查、诊断复核、补充鉴别、方案调整。诊断只写同意或修正，不重复诊断依据；鉴别只写之前病程记录（首程、主治、日常）都没提过的方向，并用已有检验、检查、查体支撑；方案只写新增、停用、调整，前两次已列的措施不再赘述。查体有今日记录就用今日的；没有新查体时沿用上次记录原文，再按今日新主诉补充相应部位；从来没有记录过的部位才写待补充。没提到的症状按上次情况考虑，不要用「较上次无变化」代替查体。'
  }
  if (/主治/.test(L) && !/首次/.test(L)) return '全文写成一段，用分号串联，不要拆小节标题或分行；只写今日变化、查体、最新检验检查、诊断分析与诊疗计划，本次不做鉴别分析；诊断依据一句带过，计划只写本次 2–3 项调整和复查；查体有今日记录就用今日的，没有新查体时沿用上次记录原文再按今日新主诉补充相应部位，从来没有记录过的部位才写待补充；检验值以最新结果为准不沿用旧值，没提到的症状按上次情况考虑但不要用「较上次无变化」代替查体。'
  if (/主治/.test(L)) {
    if (!hasFirst) return '这是首次系统分析，档案里还没有首次病程：写成一段，完整写今日变化、查体、最新检验检查、诊断及依据、鉴别诊断、2–3 项计划。鉴别每条先讲疾病特点、再结合已有资料说明；不要写「与首次不同」或「同前」。查体有今日记录就用今日的；没有新查体时沿用上次记录原文，再按今日新主诉补充相应部位；从来没有记录过的部位才写待补充。没提到的症状按上次情况考虑，不要用「较上次无变化」代替查体。'
    return '写成一段：今日变化、查体、最新检验检查、诊断分析、鉴别、精炼计划。诊断依据一句带过；鉴别只写之前病程记录没有提出的方向，并用已有检验、检查、查体支撑；计划只写本次 2–3 项调整和复查，不重复首程已列措施。查体有今日记录就用今日的；没有新查体时沿用上次记录原文，再按今日新主诉补充相应部位；从来没有记录过的部位才写待补充。没提到的症状按上次情况考虑，不要用「较上次无变化」代替查体。'
  }
  if (/查房/.test(L)) return '全文写成一段，用分号串联，不要拆小节标题或分行；先写今日症状、生命体征与查体变化，本次没提及的症状与查体沿用最近一次病程原文再按今日新主诉补充，不写「较上次无变化」这类空话，既往从未记录过才写待补充；再写最新检验检查，检验值以最新结果为准不沿用旧值；鉴别诊断逐条先讲疾病特点，再结合本例说明支持或不支持；诊疗计划分条，写复查与知情告知。'
  if (/首次病程|入院记录|首程/.test(L)) return '病例特点分条写主诉、现病史、既往史、查体、辅助检查；本次资料没有的项先从病人既往记录里带入，既往也没有才写待补充；检验值以最新结果为准；再写诊断依据、鉴别诊断（每条先疾病特点再结合本例）、诊疗计划。'
  if (/日常|病程/.test(L)) return '只写今日变化与处理，不重复入院史；本次没提及的症状、查体、一般情况沿用最近一次病程原文，按今日新主诉补充相应部位，不写「较上次无变化」这类空话，既往从未记录过才写待补充；检验只写最近值与趋势，以最新结果为准不沿用旧值，计划写本次调整。'
  if (/出院/.test(L)) return '按入院情况、诊疗经过、出院诊断、出院情况、出院医嘱依次写；出院情况里本次没提到的慢性情况沿用最近一次病程原文，出院用药按在用医嘱写；医嘱分用药、复诊、饮食、警示症状四条；检验值以最新结果为准。'
  if (/血液透析|血液透析滤过|HDF/.test(L)) return '按血液透析记录写全：透析日期与时长、透析方式、透析器型号、血流量、抗凝方案（普通肝素/低分子肝素/无肝素及剂量）、透前体重/干体重/透后体重/超滤量(UFR)、透前/透中/透后血压与心率、透析中并发症（低血压/肌肉痉挛/失衡综合征/过敏）及处理、Kt/V 或 URR、血管通路情况（内瘘/导管）、透析后医嘱与下次透析安排。'
  if (/腹膜透析|腹透/.test(L)) return '按腹膜透析记录写全：透析日期、透析液种类与浓度、灌入量、超滤量、透出液性状（浑浊提示腹膜炎）、出口处情况、有无腹痛发热等腹膜炎征象、血压体重、用药调整。'
  if (/CRRT|连续性肾脏替代|连续性血液/.test(L)) return '按 CRRT 记录写全：治疗日期与时长、模式（CVVH/CVVHD/CVVHDF）、抗凝方案（枸橼酸/普通肝素/无抗凝及剂量与监测）、置换液与流量、脱水量与目标、滤器型号与跨膜压、管路凝血情况、生命体征与电解质变化。'
  if (/透析/.test(L)) return '按透析记录写全：透析日期、方式、超滤量、抗凝方案、透前后血压与体重、透析中并发症及处理、血管通路情况、透析后医嘱。'
  if (/肾穿刺|肾活检/.test(L)) return '按肾穿刺记录写全：穿刺日期与方式、术前准备（凝血功能、血小板、血压控制、双肾B超、停用抗凝）、穿刺经过、术后卧床时间与尿色观察、有无血尿/肾周血肿等并发症及处理、标本送检情况。'
  if (/置管|深静脉|插管/.test(L)) return '按置管记录写全：置管日期、部位（颈内/股静脉）、导管型号、操作经过、术中生命体征、有无气胸/血肿/误穿动脉等并发症、导管通畅与固定、术后注意事项。'
  if (/操作/.test(L)) return '按有创操作记录写全：操作日期与名称、术前评估与知情同意、操作经过、术中生命体征、术后观察与并发症处理。'
  return ''
}

// 安徽省病历质控要求（依据《安徽省病历质量评定标准(试行)》与《病历书写基本规范》）：
// 按文书类型注入时限与内容硬指标，保证 build 生成的正文符合质控扣分点。
function qcRequirement(label) {
  const L = String(label || '')
  if (/入院记录/.test(L)) return '安徽省质控：入院记录须在入院后24小时内完成。须写全一般情况、主诉（主要症状或体征及持续时间，不用诊断名代替）、现病史（按时间顺序：发病情况、主要症状特点及发展变化、伴随症状、诊治经过及结果、发病以来一般情况）、既往史、个人史/婚育史/月经史/家族史、体格检查（按系统循序）、专科情况、辅助检查、初步诊断（多项时主次分明）、医师签名。'
  if (/首次病程|首程/.test(L)) return '安徽省质控：首次病程记录须在入院后8小时内完成。病例特点须对病史、体格检查、辅助检查全面分析归纳后写出，包含阳性发现和有鉴别诊断意义的阴性症状与体征，重点突出、逻辑性强，不得拷贝入院记录原文而未归纳提炼；拟诊讨论须写初步诊断、诊断依据，对诊断不明的写出鉴别诊断并分析；诊疗计划须写具体的检查及治疗措施安排。'
  if (/主治/.test(L) && /首次查房|首查/.test(L)) return '安徽省质控：主治医师首次查房记录须在入院后48小时内完成。须写明查房医师姓名、专业技术职务、补充的病史和体征、诊断依据与鉴别诊断的分析、诊疗计划。'
  if (/主任/.test(L) && /首次查房|首查/.test(L)) return '安徽省质控：科主任（副主任医师以上）查房记录须写明查房医师姓名、专业技术职务、对病情的分析和诊疗意见。'
  if (/主治/.test(L)) return '安徽省质控：主治医师查房记录须写明查房医师姓名、专业技术职务、对病情的分析和诊疗意见。'
  if (/主任/.test(L)) return '安徽省质控：主任医师查房记录须写明查房医师姓名、专业技术职务、对病情的分析和诊疗意见。'
  if (/住院医师/.test(L)) return '安徽省质控：住院医师查房记录须写明查房医师姓名、专业技术职务、对病情的分析和诊疗意见。'
  if (/肾穿刺|穿刺/.test(L)) return '安徽省质控：有创诊疗操作记录须在操作完成后即刻书写，含操作名称、操作时间、操作步骤、结果、患者一般情况、过程是否顺利、有无不良反应、术后注意事项及是否向患者说明、操作医师签名。'
  if (/出院/.test(L)) return '安徽省质控：出院记录须写全入院日期、出院日期、入院情况、入院诊断、诊疗经过、出院情况、出院诊断、出院医嘱、医师签名。'
  return ''
}

// 分析深度要求：让「诊断依据 / 鉴别诊断 / 上级医师分析」写出机制、分期、病因、危险分层，而不是套话。
// 只在模板正文里有「诊断依据 / 鉴别诊断 / 分析」类小节时注入，保持原有格式不动。
function analysisDepthTip(tplContent) {
  const c = String(tplContent || '')
  const need = /鉴别诊断|诊断依据|诊断复核|分析|拟诊讨论/.test(c)
  if (!need) return ''
  return '【分析深度要求】分析写机制与依据，不写套话：①病理生理链条——把异常指标串成机制（如“大量蛋白尿→低白蛋白→水肿与高凝”“eGFR下降→水钠潴留→高血压/心衰”“CKD-MBD钙磷紊乱→继发性甲旁亢”“肾性贫血”）；②分期分层——CKD 按 eGFR 写 G1~G5、AKI 按 KDIGO 分期、蛋白尿按 <0.15/0.15~3.5/≥3.5 g/24h 分层、贫血按 Hb 分级，能用下方检验解读里的分期就照写；③病因追查——写明原发还是继发性线索（糖尿病、高血压、自身免疫、感染、药物、肿瘤、遗传），并点出下一步要排除的病因；④危险分层——短期风险（高钾/急性心衰/感染/血栓）与长期风险（进展至 ESRD/心血管事件），各配一句预防或监测。'
}

// 诊疗方案具体化要求：把「诊疗计划 / 诊疗方案 / 治疗」写成可执行的条目，而不是空话。
function planSpecificTip(tplContent) {
  const c = String(tplContent || '')
  const need = /诊疗计划|诊疗方案|治疗|处理|医嘱|风险评估|健康教育/.test(c)
  if (!need) return ''
  return '【诊疗方案具体化】方案逐条写具体，不写“对症治疗”“继续目前方案”“调整治疗”这类空话；每条按「药名+剂量+用法频次+疗程+目标值+监测指标与频次+调整阈值」写。本专科优先写清：利尿剂、ACEI/ARB、SGLT2i、激素/免疫抑制剂、EPO/罗沙司他、铁剂、磷结合剂、骨化三醇、碳酸氢钠、降钾处理；每条带目标值与复查节点（如血压<130/80 mmHg、血钾 3.5~5.0 mmol/L、Hb 目标 110~120 g/L、尿蛋白下降幅度、白蛋白回升），并写达到什么标准、多久复查、不达标如何调整。'
}

// build 用的「精简病例」块；不传原文，只传关键点
function compactCase(p, cfg, tplLabel = '') {
  const pt = p ? [
    `${p.name || '（无名）'}，${p.sex || '性别待补充'}，${p.age || '年龄待补充'}岁；床号 ${p.bed || '待补充'}；住院号 ${p.mrno || '待补充'}；入院日期 ${p.admit || '待补充'}；过敏史 ${p.allergy || '待补充'}`,
    `主诊断：${oneLineText(p.diagnosis || '待补充', 40)}`,
    p.note ? `提示：${oneLineText(p.note, 40)}` : '',
  ].filter(Boolean) : ['（未选择病人）']
  const o = p ? compactOrders(p) : { text: '', count: 0, dropped: 0, dup: 0 }
  const l = p ? compactLabs(p) : { text: '', metrics: 0, checks: 0, checksShown: 0 }
  const r = p ? compactRecords(p) : { text: '', total: 0, shown: 0 }
  const m = p ? compactMaterials(p, 3, 26, tplLabel) : { text: '', total: 0, dropped: 0, excerpt: 0 }
  // 最近一次病程只留精简摘要（最多 400 字，供「本次没提及的项沿用原文」用）；不进 2300 字压缩预算，由 buildDoc 的 LIMIT 兜底
  const prior = p ? latestRecords(mergedRecords(p), 1, 400) : ''
  // 既往所有文书里已用过的鉴别病名，本次禁用（避免三份鉴别撞车）
  const allDiffNames = p ? usedDiffNames(mergedRecords(p)) : []
  const size = (x) => (x.patient.join('\n') + x.orders.text + x.labs.text + x.records.text + x.materials.text).length
  let c = { patient: pt, orders: o, labs: l, records: r, materials: m, prior, allDiffNames }
  // 预算兜底：优先保留素材摘录，再压病程与检验
  if (size(c) > 2300 && m.text) {
    const lines = m.text.split('\n').filter(x => x.startsWith('- '))
    const ex = lines.filter(x => !x.includes('目录：'))
    const dir = lines.find(x => x.includes('目录：')) || ''
    c.materials = { ...m, text: [...ex, dir].filter(Boolean).join('\n') }
  }
  if (size(c) > 2300 && r.text) c.records = { ...r, text: r.text.slice(0, 90) + '…' }
  if (size(c) > 2300 && l.metrics > 6) c.labs = { ...l, text: l.text.slice(0, 260) + '…' }
  return c
}

// 从填好的模板里抽「独立成行的小节标题」，给模型一份逐节清单（只花几十字）
function templateHeads(text) {
  const KNOWN = ['病例特点', '拟诊讨论', '初步诊断', '诊断依据', '鉴别诊断', '诊疗计划', '病程记录', '查体', '辅助检查', '上级医师意见', '诊疗方案', '入院情况', '入院诊断', '诊疗经过', '出院诊断', '出院情况', '出院医嘱', '主诉', '现病史', '既往史', '个人史', '家族史', '出院用药', '复诊', '饮食与生活方式', '警示症状', '本次查房重点', '对诊断的复核意见', '补充鉴别诊断', '方案调整', '复查与随访']
  const out = []
  for (const line of String(text || '').split('\n')) {
    const t = line.trim()
    const m = t.match(/^([^：:]{2,10})[：:]/)
    if (!m) continue
    const name = m[1].trim()
    const bare = t.replace(/[：:].*$/, '')
    const isHead = KNOWN.includes(name) || (!t.includes('{') && t.length <= 12 && bare === name)
    if (!isHead || name === '记录时间' || name === '入院日期' || name === '医师签名') continue
    if (!out.includes(name)) out.push(name)
  }
  return out.slice(0, 8)
}

function buildDoc(patientId, templateId, limit = 2000) {
  const t = getTemplate(templateId)
  if (!t) return { error: '请先选择模板' }
  const p = getPatient(patientId)
  const cfg = loadConfig()
  const c = compactCase(p, cfg, t.label)
  const priorFirst = /首次病程|首程/.test(c.materials.text)
  const priorAtt = /主治/.test(c.materials.text)
  const freshCount = p ? listMaterials(p.id).filter(m => String(m.time || '').startsWith(today())).length : 0
  const tip = docTips(t.label, { hasFirst: priorFirst, hasAtt: priorAtt })
  const qc = qcRequirement(t.label)
  const head = [
    `【病历写作设定】按「${t.label}」的模板结构写${cfg.department}病历；只用下方资料、不编造，成文需医师审核签名。`,
    tip ? `【本类文书要点】${tip}` : '',
    qc ? `【安徽省病历质控要求】${qc}` : '',
    analysisDepthTip(t.content) ? `【分析深度】${analysisDepthTip(t.content)}` : '',
    planSpecificTip(t.content) ? `【诊疗方案】${planSpecificTip(t.content)}` : '',
    `【填写规则】{字段} 用资料或既往记录填；本次没提及的沿用既往记录，既往也从未记录过才写待补充；不要把 {字段} 或资料原样回显；检验值以最新结果为准，不沿用旧值；诊断以资料里的入院/出院诊断为准，资料列得更全时补全。`,
    (!freshCount && c.materials.total && /查房|主任|主治/.test(t.label)) ? `【本次无新素材】今天没有新增素材；借阅最近一次病程和最近一次检验检查。查体直接沿用上次记录，再按今日新主诉补充相应部位；没提到的症状按上次情况考虑无变化，但不要把「较上次无变化」当作查体或整段结论，也不要编造新变化。` : '',
    /鉴别诊断/.test(String(t.content || '')) ? `【鉴别口径】鉴别诊断必须用已有的检验、检查、查体支撑；每项先讲疾病特点，再结合本例说明支持或不支持，末句给结论与待查。疾病名称不得与下方【已用鉴别病名】清单里的任何一项重复（同义名称也算），换用本例其它需要鉴别的疾病；三份文书鉴别部分的句式保持一致。` : '',
    (/鉴别诊断/.test(String(t.content || '')) && c.allDiffNames.length) ? `【已用鉴别病名（本次严禁再用这些疾病名，必须换其它疾病）】${c.allDiffNames.join('、')}` : '',
    ``,
    `【病人资料（精简，原文在病人目录）】`,
    ...c.patient,
  ]
  if (c.orders.count) head.push(`在用医嘱 ${c.orders.count} 条：\n${c.orders.text}`)
  if (c.labs.metrics || c.labs.checksShown) head.push(`检验检查：\n${c.labs.text}`)
  const insights = p ? labInsights(p) : []
  if (insights.length) head.push(`【肾内科检验解读（按最新值评估，写病程时须据此分析）】\n${insights.map(s => '- ' + s).join('\n')}`)
  if (c.materials.total) head.push(`素材（${c.materials.total} 条，按「${t.label}」挑 ${c.materials.excerpt} 条相关摘录，未全量调用）：\n${c.materials.text}`)
  if (/主治/.test(t.label) && !priorFirst) head.push('【前次文书】档案里没有已存的首次病程记录；本次按首次系统分析完整写诊断依据、鉴别和计划，不要写「同前」。')
  if (/主任/.test(t.label)) {
    if (!priorFirst && !priorAtt) head.push('【前次文书】档案里没有首次病程和主治查房记录；本次按主任首次查房完整写：诊断及依据、鉴别诊断、本次全部诊疗方案都要写出来，不要写「同前」，也不要因为套「补充/调整」而留空。')
    else if (!priorFirst) head.push('【前次文书】档案里没有首次病程记录；本次以现有资料和已存查房为参照写，不要假设首程排除过哪些病。')
    else if (!priorAtt) head.push('【前次文书】档案里没有主治查房记录；本次以首次病程为唯一前次对照，不要假设主治已排除过哪些病或已列过哪些方案。')
  }
  if (c.prior) head.push(`【既往记录（本次未提及项从这里带入原文，不要写「较上次无变化」）】\n${c.prior}`)
  else if (c.records.total && !c.materials.excerpt) head.push(`近期病程（最近 ${c.records.shown} 条，已压成一行一段）：\n${c.records.text}`)
  const TPL_TAIL = '\n\n【请补充本次信息】\n'
  const filled = fillTemplate(t, p, cfg, c)
  const heads = templateHeads(filled)
  const headLine = heads.length >= 2 ? `\n【逐节写到，不要合并】${heads.join('、')}` : ''
  const tplBody = `\n\n【模板：${t.label}】${headLine}\n${filled}`
  const headText = head.join('\n')
  // 上限：先压「病人资料」，再压模板中段；模板开头、结尾和「请补充本次信息」必须留下
  const LIMIT = Number(limit) > 0 ? Number(limit) : 2000
  const MARK = '\n…（资料过长已省略）…\n'
  const elide = (src, budget, headShare = 0.6) => {
    const str = String(src || '')
    const room = Number(budget) || 0
    if (room <= 0) return ''
    if (str.length <= room) return str
    const tailLen = Math.max(60, Math.floor(room * (1 - headShare)))
    const headLen = Math.max(0, room - tailLen - MARK.length)
    return str.slice(0, headLen) + MARK + str.slice(-tailLen)
  }
  let text = headText + tplBody + TPL_TAIL
  if (text.length > LIMIT) {
    const fixed = TPL_TAIL.length + MARK.length
    const headMin = Math.min(headText.length, 300)
    const body = elide(tplBody, Math.max(240, LIMIT - fixed - headMin), 0.55)
    const headBudget = LIMIT - fixed - body.length
    const headTrim = headText.length > headBudget ? elide(headText, headBudget, 0.8) : headText
    text = headTrim + body + TPL_TAIL
    if (text.length > LIMIT) text = elide(text, LIMIT - TPL_TAIL.length, 0.45) + TPL_TAIL
  }
  return { text, label: t.label }
}

// 从全部病程记录里抽出「已经写过的鉴别疾病名」，作为本次的禁用清单，避免多份文书鉴别病名撞车
function usedDiffNames(records) {
  const text = String(records || '')
  const names = []
  const re = /鉴别(?:诊断)?/g
  let m
  while ((m = re.exec(text))) {
    let seg = text.slice(m.index)
    const cut = seg.search(/\n(?:诊疗计划|诊疗方案|治疗方案|处理|医嘱|随访|复查|【|## )/)
    if (cut >= 0) seg = seg.slice(0, cut)
    let body = seg.replace(/^鉴别(?:诊断)?[：:]*/, '')
    let parts = body.split(/[①②③④⑤⑥⑦⑧⑨⑩]|\(?\d+[.．、)]\)?|[；;\n]/)
    if (parts.length <= 1) parts = body.split(/[、，,]/)
    for (let p of parts) {
      p = p.replace(/^[ 、,，。：:]+|[ 、,，。：:]+$/g, '')
      const name = p.split(/[：:，,。（(]/)[0].replace(/^[ 、]+|[ 、]+$/g, '')
      if (name.length >= 3 && name.length <= 18 && /病|炎|症|综合征|病变|损伤|硬化|水肿|样变|变性|梗|栓|癌|瘤/.test(name) && !names.includes(name)) names.push(name)
    }
  }
  return names
}

// 按「## 日期」切分病程，取最后 n 条完整记录，总量不超过 maxLen（从最早的开始丢）
function latestRecords(records, n, maxLen) {
  const text = String(records || '')
  const parts = text.split(/(?=^## \d{4}-\d{2}-\d{2}\b)/m).map(x => x.trim()).filter(Boolean)
  const withHead = parts.filter(x => /^## \d{4}-\d{2}-\d{2}/.test(x))
  const picked = []
  let len = 0
  for (let i = withHead.length - 1; i >= 0 && picked.length < n; i--) {
    const part = withHead[i]
    if (picked.length && len + part.length > maxLen) break
    picked.unshift(part.length > maxLen ? part.slice(0, maxLen) + '…' : part)
    len += picked[0].length
  }
  return picked.join('\n\n')
}

// ---------- 当前病历：写了什么就自动成一条 ----------
// 不预设固定份数。正文头几行里的标题决定它是什么文书，文书种类决定它排在哪一段；
// 同一类可以有多条（每天一次透析记录、一天一条病程都算），组内按日期时间排。
// 正文存在 病人/<姓名_科室>/病历文书.json；病程记录.md 仍是只追加的那份台账，两者不互相覆盖。
const DOCS_FILE = '病历文书.json'

// order 越小越靠前，同一 order 再按日期时间排。
// key 只给质控用（一类文书归一组），label 用命中时的原始叫法，避免把「透析记录」写成「有创操作记录」。
const DOC_TYPE_RULES = [
  { key: 'admit', order: 10, keys: [{ m: '入院记录', label: '入院记录' }, { m: '入院病历', label: '入院记录' }] },
  { key: 'first', order: 20, keys: [{ m: '首次病程记录', label: '首次病程记录' }, { m: '首次病程', label: '首次病程记录' }, { m: '首程', label: '首次病程记录' }] },
  { key: 'attending_first', order: 30, keys: [{ m: '主治医师首次查房', label: '主治医师首次查房记录' }, { m: '主治首次查房', label: '主治医师首次查房记录' }] },
  { key: 'director_first', order: 31, keys: [{ m: '主任医师首次查房', label: '主任医师首次查房记录' }, { m: '主任首次查房', label: '主任医师首次查房记录' }, { m: '科主任首次查房', label: '科主任首次查房记录' }, { m: '副主任医师首次查房', label: '副主任医师首次查房记录' }] },
  { key: 'superior', order: 32, keys: [{ m: '上级医师查房', label: '上级医师查房记录' }, { m: '主任医师查房', label: '主任医师查房记录' }, { m: '副主任医师查房', label: '副主任医师查房记录' }] },
  { key: 'course', order: 40, keys: [{ m: '日常病程', label: '日常病程记录' }, { m: '住院医师查房', label: '住院医师查房记录' }, { m: '主治医师查房', label: '主治医师查房记录' }, { m: '病程记录', label: '病程记录' }, { m: '查房记录', label: '查房记录' }] },
  { key: 'procedure', order: 50, keys: [{ m: '血液透析', label: '血液透析记录' }, { m: '腹膜透析', label: '腹膜透析记录' }, { m: 'CRRT', label: 'CRRT 记录' }, { m: '透析记录', label: '透析记录' }, { m: '肾穿刺', label: '肾穿刺记录' }, { m: '深静脉置管', label: '深静脉置管记录' }, { m: '置管记录', label: '置管记录' }, { m: '有创操作', label: '有创操作记录' }, { m: '操作记录', label: '操作记录' }, { m: '插管', label: '插管记录' }] },
  { key: 'summary', order: 60, keys: [{ m: '阶段小结', label: '阶段小结' }] },
  { key: 'discuss', order: 61, keys: [{ m: '疑难病例讨论', label: '疑难病例讨论记录' }, { m: '死亡病例讨论', label: '死亡病例讨论记录' }, { m: '病例讨论', label: '病例讨论记录' }, { m: '会诊记录', label: '会诊记录' }, { m: '会诊意见', label: '会诊记录' }] },
  { key: 'discharge', order: 70, keys: [{ m: '出院记录', label: '出院记录' }, { m: '出院小结', label: '出院记录' }] },
  { key: 'death', order: 71, keys: [{ m: '死亡记录', label: '死亡记录' }] },
]
const DOC_ORDER_LABEL = {
  admit: '入院记录', first: '首次病程', attending_first: '主治首次查房', director_first: '主任首次查房',
  superior: '上级医师查房', course: '病程记录', procedure: '操作 / 透析记录', summary: '阶段小结',
  discuss: '讨论与会诊', discharge: '出院记录', death: '死亡记录', other: '其他记录',
}

// 一次住院通常只应有一份的类型：同类出现多条时，「本对话病历」只载入最新那条
const ONCE_PER_ADMISSION = new Set(['admit', 'first', 'attending_first', 'director_first', 'summary', 'discharge', 'death'])

// 本次住院的时间窗：入院日期 → 出院日期；出院日期没写就一直到现在
function admissionWindow(p) {
  const from = String((p && p.admit) || '').slice(0, 10)
  const to = String((p && p.discharge) || '').slice(0, 10)
  return {
    from: /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : '',
    to: /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : '',
  }
}

// 本对话病历：只取本次住院的条目；只应有一条的类型，保留日期最新的一份
function admissionView(p, entries) {
  const w = admissionWindow(p)
  // 档案里没写出院日期时，认「出院记录 / 死亡记录」上的日期，这一条越界也不至于把后面全挡掉
  if (!w.to) {
    const endDay = entries.filter(e => e.type === 'discharge' || e.type === 'death')
      .map(e => String(e.day || '')).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop()
    if (endDay) w.to = endDay
  }
  let list = entries
  if (w.from) list = entries.filter(e => !e.day || (e.day >= w.from && (!w.to || e.day <= w.to)))
  if (!list.length) list = entries  // 日期没写时退回全部，宁可多显示也不让面板空掉
  const keep = new Map()
  const hidden = []
  const rank = (x) => `${x.day || ''}|${String(x.updated || x.at || 0).padStart(16, '0')}`
  // 折叠口径：一次住院只应有一份的类型按 type 折叠；其余类型同一天只留最新一份
  // （自动抓取常把同一份记录抓进来好几次，日期又都相同，靠 updated 取最新）
  const foldKey = (x) => ONCE_PER_ADMISSION.has(x.type)
    ? x.type
    : `${x.type}|${x.day || x.id}`
  for (const e of list) {
    const k = foldKey(e)
    const cur = keep.get(k)
    if (!cur || rank(e) > rank(cur)) { if (cur) hidden.push(cur); keep.set(k, e) } else hidden.push(e)
  }
  const out = []
  const keepIds = new Set([...keep.values()].map(e => e.id))
  for (const e of list) if (keepIds.has(e.id)) out.push(e)
  out.sort((a, b) => (a.order - b.order) || String(a.day).localeCompare(String(b.day)) || (a.at - b.at))
  return { entries: out, hidden, window: w, onlyOnce: hidden.length }
}

function docsFile(p) { return join(p.dir, DOCS_FILE) }

// 一句标题式短句 → 文书类型；同一行命中多个说法时取出现得最早、字数最长的那个
function matchDocType(text) {
  const t = String(text || '').trim()
  if (!t || t.length > 40) return null
  let best = null
  for (const rule of DOC_TYPE_RULES) {
    for (const k of rule.keys) {
      const i = t.indexOf(k.m)
      if (i < 0) continue
      if (!best || i < best.i || (i === best.i && k.m.length > best.len)) best = { rule, key: k, i, len: k.m.length }
    }
  }
  return best ? { type: best.rule.key, order: best.rule.order, label: best.key.label } : null
}

// 识别顺序：用户写的类型 → 正文前 6 行标题 → 正文头 60 字兜底 → 其他记录
// 「记录时间：2026-xx-xx」、~~删除线时间戳~~、纯日期这类是正文里的噪声首行，不是文书标题
function isNoiseTitle(s) {
  const t = String(s || '').replace(/^[~#*\s]+|[~#*\s]+$/g, '').trim()
  return !t || /^(记录时间|记录日期|时间|日期)\s*[：:]/.test(t) || /^20\d{2}[-/]\d{1,2}[-/]\d{1,2}/.test(t) || /^第[一二三四五六七八九十\d]+次/.test(t) && t.length <= 8
}

// 正文没写标准标题行时，按内容结构/首句自动生成一个标题（2.22.2）。
// 每条规则 need = 命中多少个信号词才认定该类文书；命中数多的优先。
// 肾内科专科文书（透析/肾穿刺）信号特异，优先级靠信号数自然体现。
const CONTENT_TYPE_RULES = [
  { type: 'discharge', order: 70, label: '出院记录', need: 2, signals: ['出院诊断', '出院医嘱', '出院情况', '出院日期', '入院情况', '诊疗经过', '出院带药'] },
  { type: 'first', order: 20, label: '首次病程记录', need: 2, signals: ['病例特点', '拟诊讨论', '诊断依据', '鉴别诊断', '诊疗计划', '初步诊断'] },
  { type: 'admit', order: 10, label: '入院记录', need: 2, signals: ['主诉', '现病史', '既往史', '个人史', '家族史', '体格检查', '辅助检查', '初步诊断'] },
  { type: 'summary', order: 60, label: '阶段小结', need: 1, signals: ['阶段小结', '入院以来', '现阶段小结'] },
  { type: 'director_first', order: 31, label: '主任医师首次查房记录', need: 1, signals: ['主任医师首次查房', '主任首次查房', '科主任首次查房'] },
  { type: 'attending_first', order: 30, label: '主治医师首次查房记录', need: 1, signals: ['主治医师首次查房', '主治首次查房'] },
  { type: 'superior', order: 32, label: '上级医师查房记录', need: 1, signals: ['上级医师查房', '上级医师意见', '上级医师指示'] },
  { type: 'discuss', order: 61, label: '会诊记录', need: 1, signals: ['会诊意见', '会诊医师', '会诊目的', '会诊建议'] },
  { type: 'procedure', order: 50, label: '血液透析记录', need: 2, signals: ['血液透析', '血流量', '透析液', '超滤量', '透析时长'] },
  { type: 'procedure', order: 50, label: '腹膜透析记录', need: 2, signals: ['腹膜透析', '腹透液', '留腹', '灌入量', '引流量'] },
  { type: 'procedure', order: 50, label: 'CRRT 记录', need: 2, signals: ['CRRT', '连续性肾脏替代', '置换液', '滤过分数'] },
  { type: 'procedure', order: 50, label: '肾穿刺记录', need: 2, signals: ['肾穿刺', '穿刺术后', '标本送检', '穿刺部位'] },
  { type: 'course', order: 40, label: '日常病程记录', need: 2, signals: ['患者诉', '查体', '继续目前治疗', '病情平稳', '今日查房'] },
]

// 无标准标题时的兜底生成器：先按结构信号判类型，再取首句做描述性标题，最后归「病程记录」。
// 返回多带 auto/by 两个内部字段（便于测试与调试），写盘时只取 type/order/label，不落库。
function autoDocTitle(text) {
  const body = String(text == null ? '' : text).replace(/\r\n?/g, '\n').trim()
  const flat = body.replace(/\s+/g, '')
  // 1) 结构信号：命中数达到 need 即认定，取命中最多者
  let best = null
  for (const r of CONTENT_TYPE_RULES) {
    let hit = 0
    for (const s of r.signals) if (flat.includes(s)) hit++
    if (hit >= r.need && (!best || hit > best.hit)) best = { r, hit }
  }
  if (best) return { type: best.r.type, order: best.r.order, label: best.r.label, auto: true, by: 'structure' }
  // 2) 首句提炼：第一条有意义的长句，去掉时间/称呼前缀，截 16 字
  const lines = body.split('\n').map(x => x.trim()).filter(Boolean).filter(x => !isNoiseTitle(x))
  for (const line of lines.slice(0, 6)) {
    let s = line.replace(/^[~#*\s]+|[~#*\s]+$/g, '').trim()
    s = s.split(/[。；;]/)[0].trim()
    s = s.replace(/^(今日|今天|昨日|昨晚|患者|病人|现|目前|术后第[一二三四五六七八九十\d]+天|晨起)[，,、：:\s]*/, '').trim()
    if (s.length >= 4) {
      const label = s.length > 16 ? s.slice(0, 16) + '…' : s
      return { type: 'course', order: 40, label, auto: true, by: 'leading' }
    }
  }
  // 3) 实在提炼不出：归病程记录，不再叫「其他记录」
  return { type: 'course', order: 40, label: '病程记录', auto: true, by: 'fallback' }
}

function detectDocType(text, hint) {
  const h = String(hint || '').trim()
  if (h && !isNoiseTitle(h)) {
    const r = matchDocType(h)
    if (r) return r
    if (h.length <= 30) return { type: 'other', order: 90, label: h }
  }
  const head = String(text || '').split('\n').slice(0, 12).map(x => x.trim()).filter(Boolean).filter(x => !isNoiseTitle(x)).slice(0, 6)
  for (const line of head) {
    const r = matchDocType(line)
    if (r) return r
  }
  const r2 = matchDocType(String(text || '').replace(/\s+/g, ' ').slice(0, 60))
  if (r2) return r2
  return autoDocTitle(text)
}

function dayOfDoc(content) {
  const m = String(content || '').match(/(20\d{2}-\d{2}-\d{2})/)
  return m ? m[1] : today()
}

function entryTimeMs(e) {
  if (!e) return 0
  const m = String(e.content || '').match(/记录时间[：:]\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?/)
  if (m) {
    const hhmm = m[2] ? (m[2].length === 4 ? '0' + m[2] : m[2]) : '00:00'
    const t = Date.parse(`${m[1]}T${hhmm}:00+08:00`)
    if (Number.isFinite(t)) return t
  }
  return Number(e.at || 0)
}

// 老结构（固定八槽的 docs 对象）自动摊平成条目，升级不丢字
const LEGACY_DOC_LABEL = {
  admit: '入院记录', first: '首次病程记录', attending_first: '主治医师首次查房记录',
  director_first: '主任医师首次查房记录', resident_daily: '住院医师查房记录',
  attending_daily: '主治医师查房记录', procedure: '有创操作记录', discharge: '出院记录',
}

function readEntries(id) {
  const p = getPatient(id)
  if (!p) return []
  const rec = readJson(docsFile(p), {}) || {}
  let list = []
  if (Array.isArray(rec.entries)) list = rec.entries
  else if (rec.docs && typeof rec.docs === 'object') {
    for (const [k, d] of Object.entries(rec.docs)) {
      if (!d || !String(d.content || '').trim()) continue
      const label = LEGACY_DOC_LABEL[k] || k
      const meta = detectDocType(d.content, label)
      list.push({ id: 'legacy_' + k, content: String(d.content), at: d.firstSavedAt || d.savedAt || 0, updated: d.updated || 0, type: meta.type, label: meta.label, day: dayOfDoc(d.content), history: d.history || [] })
    }
  }
  return list
    .filter(e => e && String(e.content || '').trim())
    .map(e => {
      const meta = matchDocType(e.label || '') || { type: e.type || 'other', order: 90, label: e.label || '其他记录' }
      return {
        id: String(e.id || ''),
        type: meta.type,
        order: meta.order,
        label: String(e.label || meta.label),
        day: String(e.day || dayOfDoc(e.content)),
        at: Number(e.at || 0),
        updated: Number(e.updated || e.at || 0),
        content: String(e.content),
        chars: String(e.content).length,
        history: Array.isArray(e.history) ? e.history : [],
      }
    })
    .sort((a, b) => (a.order - b.order) || String(a.day).localeCompare(String(b.day)) || (a.at - b.at))
}

// 病程记录.md 是只追加的台账，每次读都按「## 日期」切成段，自动归成「当前病历」条目。
// 只读展示、不落盘、不覆盖原文；同一天多段按正文「记录时间」或先后顺序区分。
function recordEntries(p) {
  const src = String((p && p.records) || '')
  const parts = src.split(/(?=^## \d{4}-\d{2}-\d{2}\b)/m).map(x => x.trim()).filter(x => /^## \d{4}-\d{2}-\d{2}/.test(x))
  const out = []
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i]
    const nl = seg.indexOf('\n')
    const head = nl < 0 ? seg : seg.slice(0, nl).trim()
    const body = nl < 0 ? '' : seg.slice(nl + 1).trim()
    if (!body) continue
    const day = (head.match(/^## (\d{4}-\d{2}-\d{2})/) || [])[1] || ''
    if (!day) continue
    const firstLine = body.split('\n').map(x => x.trim()).filter(Boolean)[0] || ''
    // 首行只有本身是标准文书标题才当 hint；否则（如「主诉：…」正文首行）交给 autoDocTitle 按结构推断
    const hint = matchDocType(firstLine) ? firstLine : ''
    const meta = detectDocType(body, hint)
    const base = Date.parse(day + 'T00:00:00+08:00')
    const t = entryTimeMs({ content: body, at: 0 })
    const at = (Number.isFinite(t) && t > 0) ? t : (base + i)
    out.push({
      id: 'rec_' + day + '_' + i,
      type: meta.type, order: meta.order, label: meta.label,
      day, at, updated: at,
      content: body, chars: body.length,
      history: [], fromRecord: true,
    })
  }
  return out
}

// 当前病历的完整视图：手动建在「病历文书.json」里的条目 + 病程记录.md 自动抓取的条目
function viewEntries(p, pid) {
  return readEntries(pid).concat(recordEntries(p))
}

// 统一的病程源（取消素材库/病程台账/本对话病历之间的隔离）：
// 把「本对话病历」（病历文书.json）的正式条目 + 「病程台账」（病程记录.md）合并成
// 统一的「## 日期」文本，供 build 沿用原文、鉴别病名提取、素材摘录、质控一起读。
// 用户发的病历原文直接进本对话病历后，build 与质控从这里也能读到，不用再绕病程台账。
function mergedRecords(p) {
  if (!p) return ''
  const ents = readEntries(p.id).map(e => `## ${e.day || dayOfDoc(e.content)}\n${String(e.content || '').trim()}`)
  return [...ents, String(p.records || '').trim()].filter(Boolean).join('\n\n')
}

function saveEntry(id, { entryId, content, label } = {}) {
  let newId = ''
  const p = getPatient(id)
  if (!p) return { error: '找不到这位病人' }
  const body = String(content == null ? '' : content).replace(/\r\n?/g, '\n').trim()
  if (!body) return { error: '正文是空的' }
  const entries = readEntries(id)
  const now = Date.now()
  if (entryId) {
    const idx = entries.findIndex(e => e.id === entryId)
    if (idx < 0) return { error: '找不到这一条，可能已经删掉了' }
    const prev = entries[idx]
    const meta = detectDocType(body, label || prev.label)
    entries[idx] = {
      ...prev,
      ...meta,
      type: meta.type,
      label: label && String(label).trim() ? String(label).trim() : meta.label,
      content: body,
      day: dayOfDoc(body),
      updated: now,
      history: [...prev.history, { at: prev.updated || 0, content: prev.content }].filter(x => x.content).slice(-10),
    }
  } else {
    const meta = detectDocType(body, label)
    newId = 'd' + now.toString(36) + Math.random().toString(36).slice(2, 6)
    entries.push({
      id: newId,
      type: meta.type,
      label: label && String(label).trim() ? String(label).trim() : meta.label,
      content: body,
      day: dayOfDoc(body),
      at: now,
      updated: now,
      history: [],
    })
  }
  const sorted = entries.slice().sort((a, b) => (a.order - b.order) || String(a.day).localeCompare(String(b.day)) || (a.at - b.at))
  writeJson(docsFile(p), { updated: now, entries: sorted })
  const info = readJson(join(p.dir, '病人信息.json'), {})
  info.updated = now
  writeJson(join(p.dir, '病人信息.json'), info)
  // 按 id 找刚写的那条；按 updated 找会在同一毫秒内撞到别的条目
  const saved = entryId ? sorted.find(e => e.id === entryId) : sorted.find(e => e.id === newId)
  return { ok: true, entryId: saved ? saved.id : '', label: saved ? saved.label : '', type: saved ? saved.type : '', count: sorted.length, chars: body.length }
}

function deleteEntry(id, entryId) {
  const p = getPatient(id)
  if (!p) return { error: '找不到这位病人' }
  const entries = readEntries(id).filter(e => e.id !== entryId)
  writeJson(docsFile(p), { updated: Date.now(), entries })
  return { ok: true, count: entries.length }
}

function getEntry(id, entryId) {
  return readEntries(id).find(e => e.id === entryId) || null
}

// 取单条（含病程台账自动抓取的条目）：先查手动条目，再查病程条目
function getEntryAny(id, entryId) {
  const e = getEntry(id, entryId)
  if (e) return e
  const p = getPatient(id)
  if (!p) return null
  return recordEntries(p).find(x => x.id === entryId) || null
}

// ---------- 病例质控：按《安徽省病历质量评定标准（试行）》 ----------
// 依据：安徽省卫生健康委员会 皖卫医〔2018〕40 号，2018-10-19 印发。
// 只评点「病历文本里能核」的条款；首页、知情同意书、围手术期、护理文书、字迹涂改这些
// 插件拿不到原件，一律列进「未评定」，不给默认满分。扣分只作参照，等级判定按标准的甲/乙/丙条款规则。
const QC_SOURCE = '《安徽省病历质量评定标准（试行）》（皖卫医〔2018〕40 号）'
const QC_GROUP_MAX = { admit: 15, first: 5, course: 10, superior: 10, order: 12, discharge: 8 }
const QC_ASSESSABLE = Object.values(QC_GROUP_MAX).reduce((a, b) => a + b, 0)
const ADMIT_SECTIONS = ['主诉', '现病史', '既往史', '个人史', '婚育史', '月经史', '家族史', '体格检查', '查体', '专科检查', '辅助检查', '初步诊断', '入院诊断', '医师签名', '记录时间', '一般项目']

function addDays(dateStr, n) {
  const t = Date.parse(String(dateStr || '') + 'T00:00:00+08:00')
  if (!Number.isFinite(t)) return ''
  const d = new Date(t + n * 86400000)
  const p2 = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
}

// 文书的「记录时间」优先；没写就用第一次落盘的时间
function docTimeMs(content, doc) {
  const m = String(content || '').match(/记录时间[：:]\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}:\d{2}))?/)
  if (m) {
    const hhmm = m[2] ? (m[2].length === 4 ? '0' + m[2] : m[2]) : '00:00'
    const t = Date.parse(`${m[1]}T${hhmm}:00+08:00`)
    if (Number.isFinite(t)) return t
  }
  const t2 = Number((doc && (doc.firstSavedAt || doc.savedAt)) || 0)
  return t2 > 0 ? t2 : 0
}

// 按「小节标题：」切一段正文，遇到下一个小节标题或【写作要点】就停
function sect(text, name) {
  const lines = String(text || '').split('\n')
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim()
    if (t.startsWith(name)) { start = i; break }
  }
  if (start < 0) {
    // 兜底：小节跟在别的行里写，如「婚育史：…。月经史：14岁初潮…」
    const raw = String(text || '')
    const m = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[：:]').exec(raw)
    if (!m) return ''
    let from = m.index + m[0].length
    let end = raw.length
    for (const other of ADMIT_SECTIONS) {
      if (other === name) continue
      const idx = raw.indexOf(other, from)
      if (idx >= 0 && idx < end) end = idx
    }
    return raw.slice(from, end).trim()
  }
  const out = [lines[start].trim().slice(name.length).replace(/^[：:\s]+/, '')]
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim()
    if (ADMIT_SECTIONS.some(s => s !== name && t.startsWith(s))) break
    if (/^【/.test(t)) break
    out.push(lines[i])
  }
  return out.join('\n').trim()
}

// 6 字片段重合率：判断首程是不是照抄入院记录
function overlapRatio(a, b) {
  const norm = (s) => String(s || '').replace(/[\s，。；;：:、（）()]/g, '')
  const A = norm(a)
  const B = norm(b)
  if (A.length < 60 || B.length < 60) return 0
  const grams = new Set()
  for (let i = 0; i + 6 <= B.length; i++) grams.add(B.slice(i, i + 6))
  let hit = 0
  let total = 0
  for (let i = 0; i + 6 <= A.length; i++) {
    total++
    if (grams.has(A.slice(i, i + 6))) hit++
  }
  return total ? hit / total : 0
}

function recordDays(records) {
  const text = String(records || '')
  const out = []
  for (const m of text.matchAll(/^## (\d{4}-\d{2}-\d{2})/gm)) out.push(m[1])
  return out
}

// 入院时间：优先读入院记录里的「入院日期/入院时间」，带时:分才按分钟起算；
// 只写日期时按当天 00:00 起算，比实际入院时间更早，判定只会更严不会更松。
// 返回 {ms, sure}：sure=false 表示文书里只写到日期、没写到时:分。
// 只写日期时不再假装 00:00 去判时限，宁可不判，也不给人扣一个假的丙级。
function admitTimeOf(p, admitBody) {
  const m = String(admitBody || '').match(/入院(?:日期|时间)\s*[：:]?\s*(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}[：:]\d{2}))?/)
  if (m) {
    const hhmm = m[2] ? String(m[2]).replace('：', ':').padStart(5, '0') : ''
    const t = Date.parse(`${m[1]}T${hhmm || '00:00'}:00+08:00`)
    if (Number.isFinite(t)) return { ms: t, sure: !!hhmm }
  }
  const t2 = p && p.admit ? Date.parse(p.admit + 'T00:00:00+08:00') : 0
  return { ms: Number.isFinite(t2) ? t2 : 0, sure: false }
}

function admitTimeMs(p, admitBody) {
  return admitTimeOf(p, admitBody).ms
}

function runQC(pid) {
  const p = getPatient(pid)
  if (!p) return { error: '找不到这位病人' }
  const entries = readEntries(pid)
  const issues = []
  const skipped = []
  const tips = []
  const push = (group, level, item, deduct, rule, detail) => issues.push({ group, level, item, deduct: Number(deduct) || 0, rule, detail })
  const ofType = (key) => entries.filter(e => e.type === key)
  const byAsc = (a, b) => (Number(a.at) - Number(b.at)) || String(a.day).localeCompare(String(b.day))
  const firstOf = (key) => ofType(key).slice().sort(byAsc)[0] || null
  const has = (key) => ofType(key).length > 0
  const hasAny = (...keys) => keys.some(k => has(k))
  const pick = (...keys) => { for (const k of keys) { const e = firstOf(k); if (e) return e } return null }
  // 同一类写了好几条时，正文按时间拼起来一起核
  const body = (key) => ofType(key).slice().sort(byAsc).map(e => e.content).join('\n\n')
  const orders = loadOrders(pid)
  const labs = labRecords(pid)
  const admitT = admitTimeOf(p, body('admit'))
  const admitMs = admitT.ms
  const admitSure = admitT.sure

  // 一、入院记录（15 分）
  if (!has('admit')) {
    push('admit', '丙级', '入院记录', 15, '缺入院记录或未在患者入院后 24 小时内完成或非执业医师书写（丙级条款）', '档案里没有入院记录')
  } else {
    const ms = entryTimeMs(firstOf('admit'))
    if (admitMs && ms && !admitSure) {
      tips.push('入院时间只写到日期，没写到时:分，入院记录 24 小时、首次病程 8 小时的时限没有判定；补上时:分再质控会更准')
    } else if (admitMs && ms && ms - admitMs > 24 * 3600 * 1000) {
      push('admit', '丙级', '入院记录', 0, '未在患者入院后 24 小时内完成入院记录（丙级条款）', `入院时间 ${fmt(admitMs)}，记录时间 ${fmt(ms)}，超过 24 小时`)
    }
    const chief = sect(body('admit'), '主诉')
    if (!chief) push('admit', '扣分', '入院记录·主诉', 1, '缺主诉减 1 分', '主诉一节为空')
    else {
      if (chief.replace(/\s/g, '').length > 20) push('admit', '扣分', '入院记录·主诉', 1, '主诉超过 20 个字减 1 分', `主诉 ${chief.replace(/\s/g, '').length} 字`)
      const dx = String(p.diagnosis || '').split('；')[0].trim()
      if (dx && dx.length >= 3 && chief.includes(dx)) push('admit', '扣分', '入院记录·主诉', 0.5, '用诊断代替主诉减 0.5 分', `主诉里出现了主诊断「${dx}」`)
    }
    const hpi = sect(body('admit'), '现病史')
    if (!hpi) push('admit', '扣分', '入院记录·现病史', 2.5, '现病史缺项每项减 0.5 分（共五项）', '现病史一节为空，五项全缺')
    else {
      const need = [
        ['发病情况（时间/急缓/诱因）', /诱因|原因|急|缓|起病|出现|发现/],
        ['主要症状特点及演变', /性质|特点|程度|加重|缓解|演变|持续/],
        ['伴随症状', /伴随|伴/],
        ['诊疗经过与效果', /诊治|诊疗|就诊|治疗|用药|效果/],
        ['发病以来一般情况', /精神|食欲|饮食|睡眠|大小便|体重/],
      ]
      for (const [label, re] of need) {
        if (!re.test(hpi)) push('admit', '扣分', '入院记录·现病史', 0.5, '现病史缺一项减 0.5 分', `缺「${label}」`)
      }
    }
    if (!sect(body('admit'), '既往史')) push('admit', '扣分', '入院记录·既往史', 1, '既往史缺内容减 1 分', '既往史一节为空')
    for (const s of ['个人史', '婚育史', '家族史']) {
      if (!sect(body('admit'), s)) push('admit', '扣分', `入院记录·${s}`, 1, `${s}缺一项减 1 分`, `未写${s}`)
    }
    if (String(p.sex || '') === '女' && !sect(body('admit'), '月经史')) push('admit', '扣分', '入院记录·月经史', 1, '月经史缺一项减 1 分', '女性患者未写月经史')
    const exam = sect(body('admit'), '体格检查') || sect(body('admit'), '查体')
    if (!exam) push('admit', '扣分', '入院记录·体格检查', 2, '体格检查缺项减 2 分', '没有体格检查一节')
    else {
      const vitals = ['体温', '脉搏', '呼吸', '血压'].filter(k => !exam.includes(k))
      if (vitals.length) push('admit', '扣分', '入院记录·体格检查', 2, '体格检查项目不齐全减 2 分', `生命体征缺 ${vitals.join('、')}`)
    }
    if (!sect(body('admit'), '辅助检查')) push('admit', '扣分', '入院记录·辅助检查', 1, '有辅助检查结果未记录或记录有缺陷减 1 分', '没有辅助检查一节')
    if (!sect(body('admit'), '初步诊断') && !sect(body('admit'), '入院诊断')) push('admit', '扣分', '入院记录·诊断', 2, '缺初步诊断减 2 分', '没有初步诊断/入院诊断')
    if (!/签名/.test(body('admit'))) push('admit', '扣分', '入院记录·签名', 2, '缺签名或非执业医师签名减 2 分', '正文里没有签名')
  }

  // 三、首次病程记录（5 分）
  if (!has('first')) {
    push('first', '丙级', '首次病程记录', 5, '缺首次病程记录或未在患者入院后 8 小时内完成或非执业医师书写（丙级条款）', '档案里没有首次病程记录')
  } else {
    const ms = entryTimeMs(firstOf('first'))
    if (admitMs && ms && admitSure && ms - admitMs > 8 * 3600 * 1000) {
      push('first', '丙级', '首次病程记录', 0, '未在患者入院后 8 小时内完成首次病程记录（丙级条款）', `入院时间 ${fmt(admitMs)}，记录时间 ${fmt(ms)}，超过 8 小时`)
    }
    for (const s of ['病例特点', '诊断依据', '鉴别诊断', '诊疗计划']) {
      if (!body('first').includes(s)) push('first', '扣分', '首次病程记录', 2, '病例特点/诊断依据及鉴别诊断/诊疗计划缺一项或拷贝入院记录未归纳提炼减 2 分', `缺「${s}」一节`)
    }
    if (has('admit') && overlapRatio(body('first'), body('admit')) > 0.6) {
      push('first', '扣分', '首次病程记录', 2, '拷贝入院记录内容未归纳提炼减 2 分', '首程与入院记录的文字重合度过高')
    }
  }

  // 三、一般病程记录（10 分）
  const days = recordDays(mergedRecords(p))
  if (p.admit && !has('discharge')) {
    const missDays = []
    for (let i = 0; i < 3; i++) {
      const d = addDays(p.admit, i)
      const covered = days.includes(d) || (i === 0 && has('first'))
      if (!covered) missDays.push(d)
    }
    if (missDays.length) push('course', '扣分', '一般病程记录', missDays.length * 2, '新病人入院后未连续书写 3 天病程记录（含首次病程记录），少一次减 2 分', `缺 ${missDays.join('、')}`)
  }
  const gapBreaks = []
  for (let i = 1; i < days.length; i++) {
    if ((Date.parse(days[i] + 'T00:00:00+08:00') - Date.parse(days[i - 1] + 'T00:00:00+08:00')) / 86400000 > 3) gapBreaks.push(`${days[i - 1]} → ${days[i]}`)
  }
  if (gapBreaks.length) push('course', '扣分', '一般病程记录', gapBreaks.length, '病情稳定的患者至少 3 天记录一次，少记录一次减 1 分（按病情稳定估算）', gapBreaks.slice(0, 5).join('；'))
  const orderText = orders.map(o => String(o.content || '')).join('；')
  if (/(肾穿刺|深静脉置管|置管|插管|胸腔穿刺|腹腔穿刺|透析)/.test(orderText) && !has('procedure')) {
    push('course', '乙级', '有创诊疗操作记录', 0, '缺有创诊疗操作记录（乙级条款）', '有穿刺/置管类医嘱，但没有对应的操作记录')
  }
  // 肾穿刺记录专项质控（肾内科）：术前评估与术后观察是肾穿刺记录的核心安全项
  const biopsy = entries.find(e => e.type === 'procedure' && /肾穿刺|肾活检/.test(String(e.label || '') + String(e.content || '').slice(0, 40)))
  if (biopsy) {
    const b = String(biopsy.content || '')
    const miss = []
    if (!/(凝血|血小板|PT|APTT|INR)/.test(b)) miss.push('术前凝血/血小板')
    if (!/血压/.test(b)) miss.push('血压控制')
    if (!/(B超|超声|双肾|彩超)/.test(b)) miss.push('双肾B超')
    if (!/卧床/.test(b)) miss.push('术后卧床时间')
    if (!/(尿色|血尿|尿液|肉眼)/.test(b)) miss.push('尿色/血尿观察')
    if (miss.length) push('course', '扣分', '肾穿刺记录', Math.min(2, miss.length * 0.5), '肾穿刺记录缺项：术前须评估凝血/血小板、血压、双肾B超，术后须记录卧床与尿色观察（每项减 0.5 分）', `缺 ${miss.join('、')}`)
    if (!/(并发症|血尿|血肿|感染)/.test(b)) tips.push('肾穿刺记录建议写明并发症观察（血尿/肾周血肿/感染）')
    if (/(医嘱|医嘱单)/.test(b) && !/病理/.test(b) && !/送检/.test(b)) tips.push('肾穿刺记录建议写明标本送检情况（光镜/免疫荧光/电镜）')
  }
  // 肾内科硬预警：高钾、重度贫血（安全相关，不扣分，只提示）
  const labWarn = p ? labInsights(p).filter(s => s.includes('高钾') || s.includes('重度贫血')) : []
  if (labWarn.length) tips.push(...labWarn.map(s => '警示：' + s.replace(/^⚠️ /, '')))
  if (p.admit) {
    const stay = (Date.now() - Date.parse(p.admit + 'T00:00:00+08:00')) / 86400000
    if (stay > 30 && !/阶段小结/.test(mergedRecords(p))) push('course', '乙级', '阶段小结', 0, '缺阶段小结（乙级条款）', `住院已超过 30 天（按入院日期算 ${Math.floor(stay)} 天），病程里没有阶段小结`)
  }

  // 三、上级医师查房记录（10 分）
  const superiorEntry = pick('attending_first', 'superior')
  if (!superiorEntry) {
    push('superior', '乙级', '上级医师首次查房记录', 0, '缺上级医师首次查房记录或未在患者入院 48 小时内完成（乙级条款）', '没有主治医师或上级医师首次查房记录')
  } else {
    const ms = entryTimeMs(superiorEntry)
    if (admitMs && ms && admitSure && ms - admitMs > 48 * 3600 * 1000) push('superior', '乙级', '上级医师首次查房记录', 0, '未在患者入院 48 小时内完成上级医师查房记录（乙级条款）', `超过 48 小时（记录时间 ${fmt(ms)}）`)
    if (!/(补充|分析|评估|鉴别)/.test(superiorEntry.content)) push('superior', '扣分', '上级医师查房记录', 2, '记录中对病史、体征无补充内容、缺病情评估内容减 2 分', '未见补充病史/体征或病情评估')
  }
  const directorEntry = pick('director_first', 'superior')
  if (!directorEntry) {
    push('superior', '乙级', '科主任/副高首次查房记录', 0, '缺或未在规定时限内书写科主任（副主任）或副高及以上医师首次查房记录（乙级条款）', '没有主任医师/科主任首次查房记录')
  } else {
    const ms = entryTimeMs(directorEntry)
    if (admitMs && ms && ms - admitMs > 72 * 3600 * 1000) push('superior', '乙级', '科主任/副高首次查房记录', 0, '未在患者入院 72 小时内完成科主任/副高首次查房（乙级条款）', `超过 72 小时（记录时间 ${fmt(ms)}）`)
  }

  // 五、医嘱单及辅助检查（12 分）
  if (!orders.length) {
    push('order', '丙级', '医嘱单', 12, '缺长期或临时医嘱单（丙级条款）', '医嘱记录为空')
  } else {
    const unsigned = orders.filter(o => !String(o.doctor || '').trim())
    if (unsigned.length) push('order', '扣分', '医嘱单', Math.min(12, unsigned.length * 0.5), '每项医嘱应有医师、护士签名，缺签名一处减 0.5 分', `${unsigned.length} 条医嘱没有医师签名`)
  }
  if (/(检验|检查|化验|CT|超声|核磁|B 超|心电图)/.test(orderText) && !labs.length) {
    push('order', '乙级', '辅助检查报告单', 0, '辅助检查报告单与医嘱不符，或缺对诊疗有重要价值的报告单（乙级条款）', '有检验/检查医嘱，但病历里没有对应的检验检查记录')
  }

  // 六、出院记录（8 分）
  if (hasAny('discharge', 'death')) {
    const endKeys = has('discharge') ? ['discharge'] : ['death']
    for (const s of ['入院日期', '出院日期', '入院情况', '入院诊断', '诊疗经过', '出院诊断', '出院情况', '出院医嘱']) {
      if (!body(endKeys[0]).includes(s)) push('discharge', '扣分', '出院记录', 0.5, '出院记录缺项或不规范每项减 0.5 分', `缺「${s}」`)
    }
    if (!/签名/.test(body(endKeys[0]))) push('discharge', '扣分', '出院记录', 0.5, '出院记录缺项或不规范每项减 0.5 分', '缺医师签名')
    const advice = sect(body(endKeys[0]), '出院医嘱')
    if (advice && !/(mg|g|片|粒|ml|次\/日|tid|bid|qd|口服|静滴|随访|复诊)/.test(advice)) push('discharge', '扣分', '出院记录·出院医嘱', 2, '出院医嘱不具体（未写明药名、剂量、用法、带药总量及随访要求）减 2 分', '出院医嘱里没有剂量、用法或随访')
  } else if (p.discharge) {
    push('discharge', '丙级', '出院记录', 8, '缺出院记录或未在病人离院前完成（丙级条款）', `已记录出院日期 ${p.discharge}，但没有出院记录`)
  } else {
    skipped.push('出院记录：档案里没有出院记录，也没有出院日期；患者未出院时属正常，本次未评定')
  }

  // 不计分的提示：占位符、待补充、空话——标准里属「书写不规范/缺项」，这里只提示不扣分
  const allDocs = entries.map(e => e.content).join('\n')
  if (/\{[^{}\n]+\}/.test(allDocs)) tips.push('正文里还留着 {字段} 占位符，成文前要替换成实际内容')
  const todo = (allDocs.match(/待补充/g) || []).length
  if (todo) tips.push(`有 ${todo} 处「待补充」，按标准属缺项，可能被质控扣分`)
  if (/较上次无变化/.test(allDocs + mergedRecords(p))) tips.push('出现了「较上次无变化」这类空话，本插件的写作规则不允许，省标也要求写具体所见')

  // 病程记录频次：只提示不扣分。病情稳定一般至少 3 天记一次，长段落空着医生自己看不出来。
  const flowTypes = ['course', 'attending_first', 'director_first', 'superior', 'procedure']
  const flowDays = entries.filter(e => flowTypes.includes(e.type))
    .map(e => String(e.day || '').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()
  const gaps = []
  for (let i = 1; i < flowDays.length; i++) {
    const d = Math.round((Date.parse(flowDays[i]) - Date.parse(flowDays[i - 1])) / 86400000)
    if (d > 3) gaps.push(`${flowDays[i - 1]} 到 ${flowDays[i]} 空了 ${d} 天`)
  }
  const lastDay = entries.map(e => String(e.day || '').slice(0, 10)).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop() || ''
  const endDay = String(p.discharge || '').slice(0, 10) || lastDay
  if (flowDays.length && endDay) {
    const tail = Math.round((Date.parse(endDay) - Date.parse(flowDays[flowDays.length - 1])) / 86400000)
    if (tail > 3) gaps.push(`${flowDays[flowDays.length - 1]} 到 ${endDay} 空了 ${tail} 天`)
  }
  if (gaps.length) tips.push(`病程记录间隔偏长：${gaps.slice(0, 3).join('；')}${gaps.length > 3 ? ` 等 ${gaps.length} 处` : ''}（病情稳定期一般至少 3 天记一次）`)

  const groups = Object.keys(QC_GROUP_MAX)
  const byGroup = {}
  for (const g of groups) byGroup[g] = 0
  for (const it of issues) if (it.deduct) byGroup[it.group] = (byGroup[it.group] || 0) + it.deduct
  let totalDeduct = 0
  const capped = {}
  for (const g of groups) {
    capped[g] = Math.min(QC_GROUP_MAX[g], Number((byGroup[g] || 0).toFixed(1)))
    totalDeduct += capped[g]
  }
  const score100 = Number((((QC_ASSESSABLE - totalDeduct) / QC_ASSESSABLE) * 100).toFixed(1))
  const bing = issues.filter(i => i.level === '丙级').length
  const yi = issues.filter(i => i.level === '乙级').length
  let level = ''
  if (bing) level = '丙级'
  else if (yi >= 3) level = '丙级'
  else if (yi >= 1) level = '乙级'
  else level = score100 >= 90 ? '甲级' : (score100 > 75 ? '乙级' : '丙级')
  const pass = level === '甲级' || level === '乙级'
  return {
    pid, level, pass, at: Date.now(),
    source: QC_SOURCE,
    assessable: QC_ASSESSABLE,
    deduct: Number(totalDeduct.toFixed(1)),
    score100,
    bing, yi,
    capped,
    issues,
    tips,
    skipped: [
      '病案首页（5 分）：插件不存首页，身份证号、编码等无法核对，未评定',
      '医疗知情同意书与授权委托书（10 分）：需原件与签名，未评定',
      '围手术期记录（10 分）：非手术病例按标准并入一般病程记录，本插件不判定手术属性，未评定',
      '护理文书（10 分）：不属于本插件范围，未评定',
      ...skipped,
    ],
  }
}

function qcText(qc) {
  if (!qc || qc.error) return '质控失败：' + ((qc && qc.error) || '未知原因')
  const lines = [
    `病历质控结论：${qc.level}${qc.pass ? '（合格病历）' : '（不合格病历）'}`,
    `依据：${qc.source}`,
    `可核条款 ${qc.assessable} 分中扣 ${qc.deduct} 分，折合百分制 ${qc.score100} 分（只按可核项折算，不等于官方总评分；有丙级条款时以评级为准）`,
    `丙级条款 ${qc.bing} 项，乙级条款 ${qc.yi} 项`,
    '',
  ]
  if (!qc.issues.length) {
    lines.push('没有查出条款级问题。')
  } else {
    lines.push(`问题 ${qc.issues.length} 条：`)
    qc.issues.forEach((it, i) => {
      const p2 = it.deduct ? `扣 ${it.deduct} 分` : '按评级条款判定'
      lines.push(`${i + 1}. [${it.level}·${p2}] ${it.item}：${it.detail}`)
      lines.push(`   依据：${it.rule}`)
    })
  }
  if (qc.tips.length) {
    lines.push('', '提示（不计分）：')
    for (const t of qc.tips) lines.push('- ' + t)
  }
  lines.push('', '未评定项（缺原始文书，不给默认满分）：')
  for (const s of qc.skipped) lines.push('- ' + s)
  return lines.join('\n')
}

// ---------- 视图 ----------

function input(label, bind, opts = {}) {
  return { type: 'textField', label, bind, ...opts }
}

// 当前病人：App 刷新面板只重取视图、不带参数，所以存在模块里。
function pidOf(scope, event) {
  const ev = event || {}
  const g = argOf(ev)
  const id = String(g.id || g.pid || '')
  if (id && getPatient(id)) currentPatientId = id
  return currentPatientId
}

// 表单提交值：App 给 {data:{…}}，测试桩/旧版可能给扁平字段，两种都认
// 把 App 回传的各种形状摊平成 { 字段名: 值 }。
// 见过/可能见过的形状：{data:{...}}、{"data.x":v}、{...}、值是 JSON 字符串、多套一层 data。
function flattenInto(o, out, depth) {
  if (!o || typeof o !== 'object' || Array.isArray(o) || depth > 4) return out
  for (const k of Object.keys(o)) {
    const val = o[k]
    const key = String(k).replace(/^data\./, '').replace(/^form\./, '')
    if (val && typeof val === 'object' && !Array.isArray(val)) { flattenInto(val, out, depth + 1); continue }
    if (Array.isArray(val)) continue
    if (out[key] === undefined || out[key] === '' || out[key] === null) out[key] = val
  }
  return out
}

function fieldVal(event) {
  const ev = event || {}
  const out = {}
  const put = (o) => {
    let v = o
    if (typeof v === 'string' && /^\s*[{[]/.test(v)) { try { v = JSON.parse(v) } catch {} }
    if (v && typeof v === 'object') flattenInto(v, out, 0)
  }
  put(ev.value)
  put(ev.data)
  put(ev.args)
  return out
}

// 按字段名找值：先精确名，再按「以该名结尾」（兼容 App 用标签名当键）
function fieldLike(vals, names) {
  const ok = (x) => x !== undefined && x !== null && String(x).trim() !== ''
  for (const n of names) if (ok(vals[n])) return vals[n]
  for (const k of Object.keys(vals)) {
    const lk = k.toLowerCase()
    for (const n of names) if (lk.endsWith(String(n).toLowerCase()) && ok(vals[k])) return vals[k]
    for (const n of names) if (lk.includes(String(n).toLowerCase()) && ok(vals[k])) return vals[k]
  }
  return ''
}

// 表单没取到值时，把原始事件落到配置目录，便于按真机情况定位
function dumpForm(event, action) {
  try {
    ensure()
    appendFileSync(join(DIRS.config, '参数调试.log'), `${new Date().toISOString()} ${action} ${JSON.stringify(event || {}).slice(0, 1200)}\n`)
  } catch {}
}

// 列表行点击时 App 把 action 的 args 放在 event.args，表单提交放在 event.value/data。
// 统一取值，避免某个动作只认一种形态。
function argOf(event) {
  const ev = event || {}
  const out = {}
  // 兼容：App 可能给对象、JSON 字符串，也可能多包一层 data/args/value。
  const merge = (o, depth) => {
    if (o === undefined || o === null || depth > 4) return
    if (typeof o === 'string') {
      if (!/^\s*[{[]/.test(o)) return
      try { merge(JSON.parse(o), depth + 1) } catch { return }
      return
    }
    if (typeof o !== 'object' || Array.isArray(o)) return
    for (const k of Object.keys(o)) {
      const key = String(k).replace(/^data\./, '').replace(/^form\./, '')
      const val = o[k]
      if (val && typeof val === 'object' && !Array.isArray(val)) { merge(val, depth + 1); continue }
      if (out[key] === undefined || out[key] === '' || out[key] === null) out[key] = val
    }
  }
  merge(ev.args, 0)
  merge(ev.data, 1)
  merge(ev.value && ev.value.data, 2)
  merge(ev.value, 3)
  return out
}

function actionBtn(label, action, primary) {
  return { type: 'actions', items: [{ label, action, style: primary ? 'primary' : 'plain' }] }
}

// 注册时拿到的 ctx（改标题等慢活要用），回调时再取。
let liveCtx = null

// 从回调事件里取选图结果。真机可能把结果包在 value / value.data / data 里，逐一兜底。
function pickPayload(event) {
  const e = event || {}
  const cands = [e.value, e.value && e.value.data, e.data, e]
  for (const c of cands) {
    if (c && typeof c === 'object' && (Array.isArray(c.files) || typeof c.status === 'string')) return c
  }
  return null
}

// ---------- 照片自动归位：大模型整理 → 基本信息进档案，其余进素材库 ----------

/** 从模型回复里抠出 ```json ... ``` 或裸 JSON。 */
function pickJsonBlock(text) {
  const t = String(text || '')
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = fence ? fence[1] : t
  const start = body.search(/\{/)
  if (start < 0) return null
  let depth = 0, inStr = false, esc = false
  for (let i = start; i < body.length; i++) {
    const ch = body[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') { inStr = true; continue }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        try { return JSON.parse(body.slice(start, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

const INTAKE_KINDS = [
  ['医嘱单', 'order'],
  ['检验单', 'lab'],
  ['检查单', 'report'],
  ['病历照片', 'record'],
  ['口述', 'photo'],
]
const KIND_KEY = { '医嘱单': 'order', '检验单': 'lab', '检查单': 'report', '病历照片': 'record', '病历': 'record', '口述': 'photo', '照片': 'photo' }

function normKind(raw, title = '', text = '') {
  const k = String(raw || '').trim().replace(/\s/g, '')
  if (k) {
    for (const [label, key] of INTAKE_KINDS) if (k.includes(label.slice(0, 2))) return key
  }
  // 模型没写类型时，用标题判断；标题看不出来再看正文开头
  const t = String(title || '')
  if (/医嘱|处方/.test(t)) return 'order'
  if (/CT|核磁|MRI|超声|彩超|X线|胸片|造影|影像|心电图|心电|脑电|肺功能|内镜|检查报告/i.test(t)) return 'report'
  if (/化验|检验|血生化|血常规|电解质|尿常规|凝血|血气/.test(t)) return 'lab'
  if (/入院记录|查房|病程|病历|会诊/.test(t)) return 'record'
  const b = String(text || '').slice(0, 300)
  if (/^(长期|临时)?医嘱|口服|静滴|皮下注射/.test(b)) return 'order'
  if (/主诉|现病史|既往史|查体/.test(b)) return 'record'
  return 'photo'
}

/**
 * 把模型整理好的一段 JSON 落盘：
 *   基本信息 → 病人信息（同名只补空字段）
 *   医嘱 → 医嘱记录 + 病人信息.orders
 *   检验/检查 → 检验检查.md + 病人信息.labs（同时也进素材库）
 *   病历 → 病程记录.md（追加，不覆盖）
 *   materials[] → 文字素材库
 * 返回每一类的落盘结果，便于在 toast/视图里说明。
 */
function applyIntake(sessionId, data, opts = {}) {
  const out = { created: false, bound: false, profile: [], orders: 0, labs: 0, records: 0, materials: 0, errors: [], title: '' }
  if (!data || typeof data !== 'object') { out.errors.push('没有认出内容'); return out }

  // 1) 病人：先从基本信息里认人
  let pid = (opts && opts.patientId) || resolvePatient(sessionId)
  // 认人：profile/patient/base 优先；再退到「正文里自动嗅探」，最后认扁平字段（sniffProfile 返回的就是扁平结构）
  let base = data.profile || data.patient || data.base || null
  if (!base) {
    const rawText = data.text || data.raw || data.content || ''
    if (typeof rawText === 'string' && rawText.trim()) base = sniffProfile(rawText)
  }
  if (!base && safeName(data.name)) base = data
  const baseLike = base && typeof base === 'object' && safeName(base.name) ? base : null
  if (baseLike) {
    const r = upsertProfile(baseLike)
    if (r.error) out.errors.push(`档案：${r.error}`)
    else {
      pid = r.id
      out.created = !!r.created
      out.profile = r.filled || []
      if (sessionId) { bindSession(sessionId, r.id); out.bound = true }
    }
  }
  if (!pid) { out.errors.push('没认出这是哪位病人，先在「本对话病人」里绑定或填姓名'); return out }
  if (sessionId && opts.bind !== false) { bindSession(sessionId, pid); out.bound = true }
  const p = getPatient(pid)
  if (!p) { out.errors.push('找不到病人档案'); return out }
  out.pid = pid
  out.name = p.name || ''

  // 医嘱：模型可能给数组，也可能给一整段文字
  const orders = Array.isArray(data.orders) ? data.orders : (data.order ? [data.order] : [])
  for (const o of orders.slice(0, 20)) {
    let content = String(typeof o === 'string' ? o : (o.content || o.text || '')).trim()
    if (!content) continue
    let kindRaw = String((typeof o === 'object' && o.kind) || '')
    // README 的 intake 示例写「长期：xxx」「临时：xxx」，前缀要当类型用，不能留在正文里
    const pref = content.match(/^(长期医嘱|临时医嘱|长期|临时)\s*[:：]\s*/)
    if (pref) {
      kindRaw = kindRaw || pref[1]
      content = content.slice(pref[0].length).trim()
    }
    if (!content) continue
    const kind = kindRaw.includes('临时') ? '临时' : '长期'
    const day = String(o.day || o.date || today())
    const r = addOrder(pid, { kind, content, day })
    if (r.error) out.errors.push(`医嘱：${r.error}`)
    else out.orders++
  }

  // 检验 / 检查
  const labs = Array.isArray(data.labs) ? data.labs : []
  for (const l of labs.slice(0, 20)) {
    const items = String(l.items || l.text || l.result || l.content || '').trim()
    if (!items) continue
    const kind = String(l.kind || '').includes('检查') ? '检查' : '检验'
    const r = addLab(pid, { kind, items, day: String(l.day || l.date || today()), note: String(l.note || '') })
    if (r.error) out.errors.push(`检验：${r.error}`)
    else out.labs++
  }

  // 素材：优先用模型归档好的 materials[]，没有就把医嘱/检验/病历也各存一条
  const mats = Array.isArray(data.materials) ? data.materials : []
  const pushMat = (kind, title, text) => {
    const body = String(text || '').trim()
    if (!body) return
    const r = saveMaterialText(pid, normKind(kind, title, body), title, body)
    if (r.error) out.errors.push(`素材：${r.error}`)
    else out.materials++
  }
  if (mats.length) {
    for (const m of mats.slice(0, 20)) pushMat(m.kind || m.type, m.title || m.name || '未命名', m.text || m.content || m.body)
  }
  if (!mats.length) {
    if (orders.length) pushMat('医嘱单', `医嘱 ${today()}`, orders.map(o => typeof o === 'string' ? o : (o.content || o.text || '')).filter(Boolean).join('\n'))
    for (const l of labs.slice(0, 20)) pushMat(l.kind, `${l.kind || '检验'} ${l.day || today()}`, l.items || l.text || l.result || '')
  }

  // 已写好的病历：追加进病程记录（不覆盖原文）
  const recs = Array.isArray(data.records) ? data.records : (data.record ? [data.record] : [])
  for (const r0 of recs.slice(0, 10)) {
    const text = String(typeof r0 === 'string' ? r0 : (r0.text || r0.content || '')).trim()
    if (!text) continue
    const day = String((r0 && r0.day) || (r0 && r0.date) || today())
    const r = appendRecord(pid, day, text)
    if (r.error) out.errors.push(`病程：${r.error}`)
    else out.records++
    pushMat('病历照片', `${(r0 && r0.title) || '病历 ' + day}`, text)
  }

  // 标题同步
  if (sessionId) {
    const t = syncTitle(liveCtx, sessionId, pid)
    if (t.ok) out.title = autoTitle(getPatient(pid) || {})
  }
  return out
}

/** 把一次归位结果写成一句中文，给 toast / 视图用。 */
function intakeSummary(r) {
  if (!r) return '没有可落盘的内容'
  const bits = []
  if (r.created) bits.push(`新建档案 ${r.name || ''}`)
  if (r.profile && r.profile.length) bits.push(`补 ${r.profile.length} 项基本信息`)
  if (r.orders) bits.push(`${r.orders} 条医嘱`)
  if (r.labs) bits.push(`${r.labs} 条检验检查`)
  if (r.records) bits.push(`${r.records} 段病历`)
  if (r.materials) bits.push(`${r.materials} 条素材`)
  if (!bits.length) bits.push(r.errors.length ? r.errors[0] : '没有新内容')
  const skipped = r.errors && r.errors.length ? `；${r.errors.length} 项因内容或日期不合规被跳过：${r.errors[0]}` : ''
  return bits.join('，') + skipped + '。要写病历建议新开一个对话、绑定这位病人：build 会从档案读，不必再贴原文。'
}

// ---------- 网页端只读接口 ----------
// dsh 网页/桌面里的侧边栏面板要显示病人库和共用模板库，浏览器读不到磁盘，
// 所以由这里开一条只读的 HTTP 接口给它取数。只允许本机回环地址访问，不写任何数据。

const API_PREFIX = '/local-med-workbench/api'
const API_MAX = 20000

function apiSend(res, code, body) {
  const text = JSON.stringify(body)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(text)
}

function apiLocalOnly(req) {
  const addr = (req && req.socket && req.socket.remoteAddress) || ''
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
}

function apiPatients() {
  const list = listPatients()
  const cfg = loadConfig()
  return {
    root: ROOT,
    dept: cfg.department,
    doctor: cfg.doctor || '',
    count: list.length,
    patients: list.slice(0, 200).map(p => ({
      id: p.id, name: p.name, sex: p.sex, age: p.age, dept: p.dept, bed: p.bed,
      mrno: p.mrno, admit: p.admit, diagnosis: p.diagnosis, updated: p.updated || 0, count: p.count || 0,
    })),
  }
}

function apiPatient(id) {
  const p = getPatient(id)
  if (!p) return { error: '找不到这位病人' }
  const orders = loadOrders(id).slice(0, 20).map(o => ({
    kind: o.kind, content: o.content, day: o.day, doctor: o.doctor || '', stopped: !!o.stopped,
  }))
  const labs = labRecords(id).slice(0, 20).map(l => ({ kind: l.kind, items: l.items, day: l.day, note: l.note || '' }))
  let materials = []
  try { materials = listMaterials(id).map(m => ({ time: m.time, kindLabel: m.kindLabel, title: m.title, body: clip(m.body, 2000) })) } catch { materials = [] }
  return {
    patient: {
      id: p.id, name: p.name, sex: p.sex, age: p.age, dept: p.dept, bed: p.bed, mrno: p.mrno,
      admit: p.admit, allergy: p.allergy, diagnosis: p.diagnosis, note: p.note, updated: p.updated || 0,
      records: clip(p.records || '', API_MAX),
      recordCount: (String(p.records || '').match(/^## \d{4}-\d{2}-\d{2}/gm) || []).length,
      orders, labs, materials,
    },
  }
}

function apiTemplates() {
  const list = listTemplates()
  const out = list.map(t => {
    const rec = readJson(join(DIRS.templates, t.file || `${t.id}.json`), null)
    return {
      id: t.id, label: t.label,
      updated: (rec && rec.updated) || 0,
      length: String(t.content || '').length,
      broken: !!t.broken,
      content: clip(t.content || '', API_MAX),
    }
  })
  return { count: out.length, templates: out }
}

function apiConfig() {
  const cfg = loadConfig()
  let patientCount = 0, templateCount = 0, bindingCount = 0
  try { patientCount = listPatients().length } catch { }
  try { templateCount = listTemplates().length } catch { }
  try { bindingCount = Object.keys(loadBinds() || {}).length } catch { }
  return {
    department: cfg.department, doctor: cfg.doctor || '', root: ROOT, needReview: !!cfg.needReview,
    version: VERSION, patientCount, templateCount, bindingCount,
  }
}

// 哪个对话绑了谁：只给看和解绑，绑定要看当前对话上下文，仍由工具或手机面板做。
function apiBindings() {
  const binds = loadBinds() || {}
  const out = []
  for (const sid of Object.keys(binds)) {
    const pid = String(binds[sid] || '')
    const p = pid ? getPatient(pid) : null
    out.push({
      sessionId: sid, patientId: pid,
      name: (p && p.name) || '', dept: (p && p.dept) || '', diagnosis: (p && p.diagnosis) || '',
      missing: !p,
    })
  }
  return { count: out.length, bindings: out.slice(0, 200) }
}

// 写请求的防护：只认同源（没有 Origin 头的本机请求放行），只收 JSON。
function apiSameOrigin(req) {
  const origin = String((req.headers && req.headers.origin) || '')
  if (!origin) return true
  try { return new URL(origin).host === String((req.headers && req.headers.host) || '') } catch { return false }
}

function apiReadBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('内容太大')); try { req.destroy() } catch { } ; return }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim()
        resolve(raw ? JSON.parse(raw) : {})
      } catch { reject(new Error('JSON 格式不对')) }
    })
    req.on('error', reject)
  })
}

async function apiRoute(req, res) {
  try {
    if (!apiLocalOnly(req)) { apiSend(res, 403, { error: '只允许在本机浏览器里使用' }); return }
    const url = new URL(String(req.url || '/'), 'http://localhost')
    let path = url.pathname
    if (path.startsWith(API_PREFIX)) path = path.slice(API_PREFIX.length) || '/'

    if (req.method === 'GET') {
      if (path === '/patients') { apiSend(res, 200, apiPatients()); return }
      if (path === '/patient') {
        const id = url.searchParams.get('id') || ''
        const body = apiPatient(id)
        apiSend(res, body.error ? 404 : 200, body)
        return
      }
      if (path === '/templates') { apiSend(res, 200, apiTemplates()); return }
      if (path === '/template') {
        const t = getTemplate(url.searchParams.get('id') || '')
        if (!t || !t.id) { apiSend(res, 404, { error: '找不到这个模板' }); return }
        apiSend(res, 200, { template: { id: t.id, label: t.label || t.id, content: t.content || '', updated: t.updated || 0 } })
        return
      }
      if (path === '/config') { apiSend(res, 200, apiConfig()); return }
      if (path === '/bindings') { apiSend(res, 200, apiBindings()); return }
      if (path === '/session') {
        const sid = url.searchParams.get('session') || ''
        if (!sid) { apiSend(res, 400, { error: '要传 session' }); return }
        const binds = loadBinds() || {}
        const pid = String(binds[sid] || '')
        const p = pid ? getPatient(pid) : null
        const all = p ? viewEntries(p, pid) : []
        const view = p ? admissionView(p, all) : { entries: [], hidden: [], window: {}, onlyOnce: 0 }
        const entries = view.entries.map(e => ({
          id: e.id, type: e.type, order: e.order, label: e.label, day: e.day,
          at: e.at, updated: e.updated, chars: e.chars,
        }))
        apiSend(res, 200, {
          sessionId: sid,
          bound: p ? pid : '',
          patient: p ? { id: pid, name: p.name, sex: p.sex, age: p.age, dept: p.dept, bed: p.bed, mrno: p.mrno, admit: p.admit, discharge: p.discharge, diagnosis: p.diagnosis } : null,
          missing: !p && !!pid,
          count: entries.length,
          total: all.length,
          admission: { from: view.window.from || '', to: view.window.to || '' },
          collapsed: view.hidden.length,
          entries,
        })
        return
      }
      if (path === '/entries') {
        const pid = url.searchParams.get('patient') || ''
        if (!getPatient(pid)) { apiSend(res, 404, { error: '找不到这位病人' }); return }
        const entries = readEntries(pid).map(e => ({
          id: e.id, type: e.type, order: e.order, label: e.label, day: e.day,
          at: e.at, updated: e.updated, chars: e.chars,
        }))
        apiSend(res, 200, { count: entries.length, entries })
        return
      }
      if (path === '/entry') {
        const pid = url.searchParams.get('patient') || ''
        const e = getEntry(pid, url.searchParams.get('id') || '')
        if (!e) { apiSend(res, 404, { error: '找不到这一条' }); return }
        apiSend(res, 200, { entry: { id: e.id, type: e.type, label: e.label, day: e.day, updated: e.updated, content: clip(e.content, 20000) } })
        return
      }
      if (path === '/qc') {
        const pid = url.searchParams.get('patient') || ''
        const qc = runQC(pid)
        if (qc.error) { apiSend(res, 404, { error: qc.error }); return }
        apiSend(res, 200, {
          qc: {
            level: qc.level, pass: !!qc.pass, source: qc.source, deduct: qc.deduct,
            assessable: qc.assessable, score100: qc.score100, bing: qc.bing, yi: qc.yi,
            issues: qc.issues, tips: qc.tips || [], skipped: qc.skipped,
          },
          text: qcText(qc),
        })
        return
      }
      if (path === '/health') { apiSend(res, 200, { ok: true, version: VERSION }); return }
      apiSend(res, 404, { error: '未知接口' })
      return
    }

    if (req.method === 'POST') {
      if (!apiSameOrigin(req)) { apiSend(res, 403, { error: '请求来源不对，拒绝写入' }); return }
      const type = String((req.headers && req.headers['content-type']) || '')
      if (!type.includes('application/json')) { apiSend(res, 415, { error: '请用 application/json 提交' }); return }
      const body = await apiReadBody(req)

      if (path === '/patient/save') {
        const r = savePatient(body || {})
        apiSend(res, r.error ? 400 : 200, r.error ? { error: r.error } : { ok: true, id: r.id })
        return
      }
      if (path === '/patient/delete') {
        const r = deletePatient(String((body && body.id) || ''))
        apiSend(res, r.error ? 400 : 200, r.error ? { error: r.error } : { ok: true })
        return
      }
      if (path === '/template/save') {
        const r = saveTemplate(body || {})
        apiSend(res, r.error ? 400 : 200, r.error ? { error: r.error } : { ok: true, id: r.id })
        return
      }
      if (path === '/template/delete') {
        const r = deleteTemplate(String((body && body.id) || ''))
        apiSend(res, r.error ? 400 : 200, r.error ? { error: r.error } : { ok: true })
        return
      }
      if (path === '/config/save') {
        const next = saveConfig({ department: String((body && body.department) || ''), doctor: String((body && body.doctor) || '') })
        apiSend(res, 200, { ok: true, config: { department: next.department, doctor: next.doctor || '' } })
        return
      }
      if (path === '/templates/seed') {
        const added = seedTemplates()
        apiSend(res, 200, { ok: true, added })
        return
      }
      if (path === '/session/bind') {
        const sid = String((body && body.session) || '')
        const pid = String((body && body.patient) || '')
        if (!sid) { apiSend(res, 400, { error: '要传 session' }); return }
        if (pid && !getPatient(pid)) { apiSend(res, 404, { error: '找不到这位病人' }); return }
        bindSession(sid, pid)
        apiSend(res, 200, { ok: true, bound: pid })
        return
      }
      if (path === '/entry/save') {
        const r = saveEntry(String((body && body.patient) || ''), {
          entryId: String((body && body.id) || '') || undefined,
          label: String((body && body.label) || '') || undefined,
          content: String((body && body.content) || ''),
        })
        apiSend(res, r.error ? 400 : 200, r.error ? { error: r.error } : { ok: true, entryId: r.entryId, label: r.label, type: r.type, count: r.count })
        return
      }
      if (path === '/entry/delete') {
        const r = deleteEntry(String((body && body.patient) || ''), String((body && body.id) || ''))
        apiSend(res, r.error ? 400 : 200, r.error ? { error: r.error } : { ok: true, count: r.count })
        return
      }
      if (path === '/binding/delete') {
        const sid = String((body && body.sessionId) || '')
        if (!sid) { apiSend(res, 400, { error: '要传 sessionId' }); return }
        bindSession(sid, '')
        apiSend(res, 200, { ok: true })
        return
      }
      apiSend(res, 404, { error: '未知接口' })
      return
    }

    apiSend(res, 405, { error: '只支持 GET 和 POST' })
  } catch (e) {
    try { apiSend(res, 500, { error: String((e && e.message) || e) }) } catch { }
  }
}

let promptHost = null
let promptDispose = null

// 按配置开关同步系统提示段；关闭时撤销，开启时重注册。
function syncAgentPrompt() {
  if (!promptHost || !promptHost.systemPrompt) return
  try { if (promptDispose) { promptDispose(); promptDispose = null } } catch { }
  const cfg = loadConfig() || {}
  if (cfg.agentPrompt === false) return
  try {
    const d = promptHost.systemPrompt.section({ name: 'med:workbench-role', order: 8000, text: AGENT_PROMPT })
    promptDispose = typeof d === 'function' ? d : null
  } catch { promptDispose = null }
}

export function apply(ctx) {
  liveCtx = ctx
  try { ensure() } catch { }
  // ---- 内置提示词：宿主提供 systemPrompt 才注册，缺服务时整段跳过 ----
  ctx.inject(['systemPrompt'], (inner) => {
    promptHost = inner
    syncAgentPrompt()
  })
  // ---- 网页端只读接口：侧边栏面板取数用，宿主有 webServer 才注册 ----
  ctx.inject(['webServer'], (inner) => {
    inner.effect(() => inner.webServer.register({ kind: 'prefix', path: API_PREFIX, handler: apiRoute }), 'local-med-workbench: web api')
  })
  // ---- dsh-go 手机 App：原有面板。只有宿主提供 dshGo 时才注册 ----
  ctx.inject(['dshGo'], (inner) => {
    liveCtx = inner
    const ctx = inner
    // 病人库不再单独注册面板（dsh-go 只接受 4 个面板，仓库里已并入「病案」）

    // 模板维护已并入设置页（settings）

    registerTemplatesPanel(ctx)
    registerSessionPanels(ctx)
    registerSettingsPanel(ctx)
  })
  // ---- DSH（web / headless）与 dsh-go 引擎：模型可调用的工具。只有宿主提供 tools 时才注册 ----
  ctx.inject(['tools'], (inner) => {
    try {
      registerTools(inner)
    } catch (e) {
      // 工具面失败不能把面板面一起拖死；把原因留在日志里
      console.error('[local-med-workbench] 工具注册失败：', (e && e.stack) || e)
    }
  })
}

// 动态病人面板：dshGo 只认清单里声明的面板 id，这里用固定代理面板承载详情。
// 一个面板按「信息 / 医嘱 / 检验检查 / 病历」四块组织，对应四项日常工作。
let settingTpl = ''
let settingNew = false
// 对话里刚识别出来、等着填进病人档案表单的内容：{ id, at, data }
let pendingProfile = null
// 自动绑定输入区是否展开
let autoBindOpen = false
const PENDING_TTL = 2 * 60 * 60 * 1000

function setPending(id, data) {
  pendingProfile = { id, at: Date.now(), data: { ...(data || {}) } }
}

function takePending(id) {
  if (!pendingProfile) return null
  if (Date.now() - pendingProfile.at > PENDING_TTL) { pendingProfile = null; return null }
  if (id && pendingProfile.id && pendingProfile.id !== id) return null
  return pendingProfile
}

// 面板级的小状态：App 刷新只重取视图，所以存在模块里，点一次按钮改一次。
let patientQuery = ''       // 病人库搜索词
let templateQuery = ''      // 模板库搜索词
let templateMode = 'edit'   // 模板：edit 编辑 / preview 只读预览
let openForm = ''           // 本对话病人里展开的录入表单：order / lab / record
let matForm = ''            // 本对话素材库里展开的表单：order / lab / record / intake
let askDeletePatient = ''   // 病人库：等到确认删除的 id
let askDeleteTemplate = false // 模板库：等确认删除
let askUnbind = false       // 设置：等确认解绑
let lastExportTip = ''      // 导出结果一句话，放在设置页顶上

const NODE_TYPES = ['text', 'callout', 'keyValue', 'list', 'form', 'actions', 'emptyState', 'divider', 'codeBlock', 'stack', 'textField']

// 面板的「展开了哪个表单/在看哪一条」这类小状态原本是模块级的，
// 两条对话来回切会串（A 点开录医嘱，B 的病案面板也跟着展开）。
// 这里在每次 view / action 前按 sessionId 切一下，换对话就收起临时状态。
let uiScopeSid = ''
function uiScope(scope) {
  const sid = String((scope && scope.sessionId) || '')
  if (sid === uiScopeSid) return
  uiScopeSid = sid
  openForm = ''
  matForm = ''
  autoBindOpen = false
  libOpen = false
  libQuery = ''
  patientQuery = ''
  templateQuery = ''
  askDeletePatient = ''
  askDeleteTemplate = false
  askUnbind = false
  lastExportTip = ''
  docOpen = ''
  docEditing = false
  docAppending = false
  docNewOpen = false
  askDelEntry = ''
  pendingProfile = null
}

// 所有 dshGo 面板都从这里注册：view 和每个 action 先过一遍 uiScope
function registerGoPanel(hook, id, spec) {
  const actions = {}
  for (const k of Object.keys(spec.actions || {})) {
    actions[k] = (scope, event) => { uiScope(scope); return spec.actions[k](scope, event) }
  }
  hook.panel(id, {
    ...spec,
    view: (scope, caps) => { uiScope(scope); return spec.view(scope, caps) },
    actions,
  })
}

function sectionLabel(text) {
  return { type: 'text', text, style: { weight: 'bold' } }
}

function caption(text) {
  return { type: 'text', text, tone: 'muted', style: { size: 'caption' } }
}

function matchPatient(p, q) {
  const s = String(q || '').trim().toLowerCase()
  if (!s) return true
  const hay = [p.name, p.bed, p.mrno, p.diagnosis, p.dept, p.id].map(x => String(x || '').toLowerCase()).join(' ')
  return hay.includes(s)
}

function matchTemplate(t, q) {
  const s = String(q || '').trim().toLowerCase()
  if (!s) return true
  const hay = [t.label, t.id, String(t.content || '').slice(0, 2000)].map(x => String(x || '').toLowerCase()).join(' ')
  return hay.includes(s)
}

function stamp() {
  const d = new Date()
  const p2 = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`
}

function dayOf(ms) {
  const n = Number(ms) || 0
  if (!n) return ''
  const d = new Date(n)
  const p2 = (x) => String(x).padStart(2, '0')
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
}

// 把一位病人的档案拼成可读的 markdown（导出用）
function patientMarkdown(p) {
  const orders = loadOrders(p.id)
  const labs = labRecords(p.id)
  let mats = []
  try { mats = listMaterials(p.id) } catch { mats = [] }
  const lines = [
    `# ${p.name || '（无姓名）'}（${p.id}）`,
    '',
    `- 性别：${p.sex || '待补充'}`,
    `- 年龄：${p.age || '待补充'}`,
    `- 科室：${p.dept || '待补充'}`,
    `- 床号：${p.bed || '待补充'}`,
    `- 住院号：${p.mrno || '待补充'}`,
    `- 入院日期：${p.admit || '待补充'}`,
    `- 过敏史：${p.allergy || '待补充'}`,
    `- 主诊断：${p.diagnosis || '待补充'}`,
    p.note ? `- 重要提示：${p.note}` : '',
    '',
    '## 医嘱',
    ...(orders.length ? orders.map(o => `- ${o.day} ${o.kind}${o.stopped ? '（已停）' : ''}：${oneLine(o.content)}`) : ['（无）']),
    '',
    '## 检验检查',
    ...(labs.length ? labs.map(l => `- ${l.day} ${l.kind}：${oneLine(l.items)}`) : ['（无）']),
    '',
    '## 素材',
    ...(mats.length ? mats.map(m => `- ${m.time} ${m.kindLabel} ${m.title || ''}`) : ['（无）']),
    '',
    '## 病程记录',
    String(p.records || '（暂无）'),
  ]
  return lines.filter(x => x !== '').join('\n')
}

function writeExport(name, text) {
  const dir = join(ROOT, '导出')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name)
  writeFileSync(file, text, 'utf8')
  return { file, chars: text.length }
}

function exportOnePatient(id) {
  const p = getPatient(id)
  if (!p) return { error: '找不到这位病人' }
  return writeExport(`${p.id}-${stamp()}.md`, patientMarkdown(p))
}

function exportAllPatients() {
  const list = listPatients()
  if (!list.length) return { error: '病人库还是空的，没有可导出的档案' }
  const parts = [`# 病历工作台导出（${stamp()}）`, '', `共 ${list.length} 位病人；数据目录 ${ROOT}`, '']
  for (const p of list) {
    parts.push(patientMarkdown(p), '', '---', '')
  }
  return writeExport(`全部病人-${stamp()}.md`, parts.join('\n'))
}

// 数据体检：只做只读检查，报告问题，不动任何文件
function dataHealth() {
  const notes = []
  let list = []
  try { list = listPatients() } catch (e) { notes.push(`读病人目录失败：${(e && e.message) || e}`) }
  let binds = {}
  try { binds = loadBinds() || {} } catch { binds = {} }
  let tpls = []
  try { tpls = listTemplates() } catch { tpls = [] }
  const empty = list.filter(p => !String(p.name || '').trim())
  if (empty.length) notes.push(`${empty.length} 位病人没有姓名（${empty.slice(0, 3).map(p => p.id).join('、')}）`)
  const noDiag = list.filter(p => !String(p.diagnosis || '').trim())
  if (noDiag.length) notes.push(`${noDiag.length} 位病人主诊断空着`)
  const noRec = list.filter(p => !String(p.records || '').trim())
  if (noRec.length) notes.push(`${noRec.length} 位病人还没有病程记录`)
  const stray = Object.keys(binds).filter(sid => {
    const pid = String(binds[sid] || '')
    return pid && !list.some(p => p.id === pid)
  })
  if (stray.length) notes.push(`${stray.length} 条对话绑定指向已不存在的病人（不影响使用，会自动当未绑定）`)
  if (!tpls.length) notes.push('模板库是空的，生成病历前要先新建或「写入内置模板」')
  let orders = 0
  let labs = 0
  for (const p of list) {
    try { orders += loadOrders(p.id).length } catch {}
    try { labs += labRecords(p.id).length } catch {}
  }
  const head = `病人 ${list.length} 位 · 模板 ${tpls.length} 份 · 对话绑定 ${Object.keys(binds).length} 条 · 医嘱 ${orders} 条 · 检验检查 ${labs} 次`
  if (!notes.length) return `体检通过：${head}。没有发现问题。`
  return `体检结果：${head}。发现 ${notes.length} 处可留意的地方：${notes.join('；')}`
}

// ---------- 共用模板库：所有对话都能进，模板是所有病历的标准格式 ----------
function registerTemplatesPanel(ctx) {
  registerGoPanel(ctx.dshGo, 'templates', {
    view: (scope) => {
      let tpls = []
      try { tpls = listTemplates() } catch { tpls = [] }
      const children = [
        { type: 'callout', tone: 'info', text: `模板库对所有对话共用，存在 ${ROOT}/模板/。生成病历时按这里的格式出文，改动立刻对所有病人生效。` },
      ]
      const q = templateQuery
      if (tpls.length > 5 || q) {
        children.push({ type: 'form', submitLabel: q ? '重新搜索' : '搜索模板', submit: 'tplsearch', children: [
          input('搜索（名称 / 正文里的字）', 'data.tq', { value: q, placeholder: '如：出院 / 查房 / 既往史' }),
        ] })
      }
      const shown = tpls.filter(t => matchTemplate(t, q))
      if (!tpls.length) {
        children.push({ type: 'emptyState', title: '还没有模板', message: '点下面「新建模板」，或告诉我需要哪种文书，我帮你起稿。' })
      } else if (!shown.length) {
        children.push({ type: 'emptyState', title: `没有匹配「${q}」的模板`, message: '换个关键词，或清空搜索。' })
        children.push(actionBtn('清空搜索', 'tplclear'))
      } else {
        children.push({ type: 'list', id: 'tpllist', items: shown.slice(0, 30).map(t => ({
          id: String(t.id),
          title: `${t.id === templateTpl ? '▣ ' : ''}${t.label}`,
          subtitle: `${clip(String(t.content || '').replace(/\n/g, ' '), 40)}`,
          trailing: `${String(t.content || '').length} 字${t.updated ? ' · ' + dayOf(t.updated) : ''}`,
          icon: 'document',
          action: { id: 'edittpl', args: { id: String(t.id) } },
        })) })
        if (shown.length > 30) children.push(caption(`只列前 30 份（共 ${shown.length}），用搜索缩小范围。`))
      }
      children.push({ type: 'actions', items: [
        { label: '新建模板', action: 'newtpl', style: 'primary' },
        { label: '病案', action: 'gosession', icon: 'note' },
      ] })
      if (templateTpl) {
        let t = {}
        try { t = getTemplate(templateTpl) || {} } catch { t = {} }
        const full = String(t.content || '')
        children.push({ type: 'divider' })
        children.push({ type: 'text', text: `${templateMode === 'preview' ? '预览' : '编辑'}：${t.label || ''}`, style: { weight: 'bold' } })
        children.push({ type: 'actions', items: templateMode === 'preview'
          ? [{ label: '改为编辑', action: 'tpledit', style: 'primary' }, { label: '取消选中', action: 'canceltpl' }]
          : [{ label: '只看不写', action: 'tplpreview' }, { label: '取消选中', action: 'canceltpl' }] })
        if (templateMode === 'preview') {
          children.push({ type: 'codeBlock', code: full || '（空模板）', language: 'markdown' })
          children.push(caption(`全文 ${full.length} 字，占位符原样显示；要改字点上面「改为编辑」。`))
        } else {
          children.push({ type: 'form', submitLabel: '保存', submit: 'savetpl', children: [
            input('模板名称', 'data.tlabel', { value: t.label || '', maxLength: 2000 }),
            input('模板正文', 'data.tcontent', { value: full, multiline: true, maxLines: 8, maxLength: 2000 }),
          ] })
          children.push(caption(`全文 ${full.length} 字。正文框最多放 2000 字，超出的部分用下面「续写」补。`))
          children.push(caption('可用占位符：{姓名} {性别} {年龄} {床号} {科室} {入院日期} {主诉} {主诊断} {诊断依据} {医嘱} {检验检查} {近期病程}。'))
          children.push({ type: 'divider' })
          if (appendOpen) {
            children.push({ type: 'text', text: `在「${t.label || ''}」末尾追加一段（现在共 ${full.length} 字）`, style: { weight: 'bold' } })
            children.push({ type: 'form', submitLabel: '追加到模板末尾', submit: 'appendtpl', children: [
              input('追加的内容（一次性可写 2000 字，可反复追加）', 'data.append', { multiline: true, maxLines: 8, maxLength: 2000, placeholder: '接在模板最后面的一段正文' }),
            ] })
            children.push(actionBtn('收起续写', 'appendclose'))
          } else {
            children.push(actionBtn('续写一段', 'appendopen'))
          }
        }
        const cutItems = [{ label: '复制一份', action: 'copytpl' }]
        if (askDeleteTemplate) {
          children.push({ type: 'callout', tone: 'warn', text: `确认删除「${t.label || ''}」？原文件会加 _已删除_ 前缀留着，不会真的抹掉。` })
          cutItems.push({ label: '确认删除', action: 'deltpldo', style: 'primary' }, { label: '取消删除', action: 'deltplcancel' })
        } else {
          cutItems.push({ label: '删除模板', action: 'deltpl' })
        }
        if (full.includes(CUT_MARK)) cutItems.push({ label: '删掉最后一段续写', action: 'cuttail' })
        children.push({ type: 'actions', items: cutItems })
      } else if (tpls.length) {
        children.push({ type: 'emptyState', title: '还没选中模板', message: '点上面任意一份，正文会出现在这里，可以直接改，也可以只看不写。' })
      }
      if (templateNew) {
        children.push({ type: 'divider' })
        children.push(sectionLabel('新建模板'))
        children.push({ type: 'form', submitLabel: '创建模板', submit: 'createtpl', children: [
          input('模板名称', 'data.nlabel', { placeholder: '如：术前小结 / 出院小结' }),
          input('模板内容', 'data.ncontent', { multiline: true, maxLines: 8, maxLength: 2000, placeholder: '可用 {姓名} {初步诊断} 等占位符' }),
        ] })
        children.push({ type: 'actions', items: [{ label: '取消', action: 'cancelnew' }] })
      }
      return { v: 2, type: 'stack', title: '共用模板库', children }
    },
    data: (scope, emit) => {
      let n = 0
      try { n = listTemplates().length } catch {}
      let t = {}
      try { if (templateTpl) t = getTemplate(templateTpl) || {} } catch {}
      // 表单字段的初值必须走 data 推送：App 里 bind 的值优先于组件上的 value
      emit({
        count: n,
        q: templateQuery,
        tlabel: String(t.label || ''),
        tcontent: String(t.content || ''),
        nlabel: '',
        ncontent: '',
      })
      return () => {}
    },
    actions: {
      tplsearch: (scope, event) => {
        const v = fieldVal(event)
        templateQuery = String(fieldLike(v, ['tq', 'q', '搜索']) || '').trim()
        return { patch: { q: templateQuery }, toast: templateQuery ? `已按「${templateQuery}」筛选` : '已显示全部模板', refresh: true }
      },
      tplclear: () => { templateQuery = ''; return { patch: { q: '' }, toast: '已清空搜索', refresh: true } },
      tplpreview: () => { templateMode = 'preview'; return { toast: '只看不写，点「改为编辑」再动笔', refresh: true } },
      tpledit: () => { templateMode = 'edit'; return { refresh: true } },
      edittpl: (scope, event) => {
        const id = String(argOf(event).id || '')
        if (!id) return { toast: '没拿到这条模板的编号，请再点一次' }
        if (!getTemplate(id)) return { toast: '找不到该模板' }
        templateTpl = id
        templateNew = false
        appendOpen = false
        askDeleteTemplate = false
        currentTemplateId = id
        const t = getTemplate(id)
        // 输入框初值只能靠 patch 回写面板数据（value 会被 bind 覆盖，data() 只在打开面板时取一次）
        return { patch: { tlabel: String((t && t.label) || ''), tcontent: String((t && t.content) || '') }, refresh: true }
      },
      newtpl: () => { templateNew = true; templateTpl = ''; return { patch: { nlabel: '', ncontent: '' }, refresh: true } },
      savetpl: (scope, event) => {
        const v = fieldVal(event)
        let content = String(fieldLike(v, ['tcontent', 'content', '模板内容', 'text']))
        const find = String(v.tfind || '')
        if (find) {
          const t0 = getTemplate(templateTpl)
          if (!t0) return { toast: '找不到该模板' }
          const old = String(t0.content || '')
          if (!old.includes(find)) return { toast: '没找到「改哪一段」里那段原文，请原样粘贴', refresh: true }
          content = old.split(find).join(content)
        }
        const label2 = String(fieldLike(v, ['tlabel', 'label', '模板名称', 'name'])).trim()
        if (!label2) { dumpForm(event, 'savetpl'); return { toast: '请填写模板名称' } }
        const r = saveTemplate({ id: templateTpl, label: label2, content })
        if (r.error) return { toast: r.error }
        return { patch: { tlabel: label2, tcontent: content }, toast: `已保存：${label2}`, refresh: true }
      },
      copytpl: () => {
        if (!templateTpl) return { toast: '先选一份模板' }
        const t = getTemplate(templateTpl)
        if (!t) return { toast: '找不到该模板' }
        const r = saveTemplate({ label: `${t.label} 副本`, content: t.content })
        if (r.error) return { toast: r.error }
        templateTpl = r.id
        return { patch: { tlabel: `${t.label} 副本`, tcontent: String(t.content || '') }, toast: `已复制：${t.label} 副本`, refresh: true }
      },
      deltpl: () => {
        if (!templateTpl) return { toast: '先选一份模板' }
        askDeleteTemplate = true
        return { refresh: true }
      },
      deltpldo: () => {
        if (!templateTpl) return { toast: '先选一份模板' }
        const r = deleteTemplate(templateTpl)
        templateTpl = ''
        appendOpen = false
        askDeleteTemplate = false
        templateMode = 'edit'
        return r.error
          ? { toast: r.error, patch: { tlabel: '', tcontent: '' }, refresh: true }
          : { toast: '已删除模板', patch: { tlabel: '', tcontent: '' }, refresh: true }
      },
      deltplcancel: () => { askDeleteTemplate = false; return { toast: '没删，模板还在', refresh: true } },
      appendopen: () => { appendOpen = true; return { refresh: true } },
      appendclose: () => { appendOpen = false; return { refresh: true } },
      cuttail: () => {
        if (!templateTpl) return { toast: '先选一份模板' }
        const t = getTemplate(templateTpl)
        if (!t) return { toast: '找不到该模板' }
        const old = String(t.content || '')
        const i = old.lastIndexOf(CUT_MARK)
        if (i < 0) return { toast: '这份模板没有「续写」的段落' }
        const keep = old.slice(0, i).replace(/\n+$/, '')
        const r = saveTemplate({ id: t.id, label: t.label, content: keep })
        if (r.error) return { toast: r.error }
        return { patch: { tlabel: t.label, tcontent: keep }, toast: `已删除最后一段，现在 ${keep.length} 字`, refresh: true }
      },
      appendtpl: (scope, event) => {
        if (!templateTpl) return { toast: '先选一份模板' }
        const t = getTemplate(templateTpl)
        if (!t) return { toast: '找不到该模板' }
        const v = fieldVal(event)
        const seg = String(v.append || '').replace(/\s+$/, '')
        if (!seg.trim()) { appendOpen = false; return { refresh: true } }
        const old = String(t.content || '')
        const sep = old && !/\n$/.test(old) ? '\n' : ''
        const r = saveTemplate({ id: t.id, label: t.label, content: old + sep + CUT_MARK + seg })
        if (r.error) return { toast: r.error }
        appendOpen = true
        const full = old + sep + CUT_MARK + seg
        return { patch: { tlabel: t.label, tcontent: full }, toast: `已追加 ${seg.trim().length} 字，模板现在 ${old.length + sep.length + seg.length} 字`, refresh: true }
      },
      canceltpl: () => { templateTpl = ''; appendOpen = false; return { patch: { tlabel: '', tcontent: '' }, refresh: true } },
      cancelnew: () => { templateNew = false; return { patch: { nlabel: '', ncontent: '' }, refresh: true } },
      createtpl: (scope, event) => {
        const v = fieldVal(event)
        const label = String(fieldLike(v, ['nlabel', 'label', '模板名称', 'name'])).trim()
        const content = String(fieldLike(v, ['ncontent', 'content', '模板内容', 'text']))
        if (!label) { dumpForm(event, 'createtpl'); return { toast: '请填写模板名称' } }
        const r = saveTemplate({ label, content })
        if (r.error) return { toast: r.error }
        templateNew = false
        templateTpl = r.id
        return { patch: { tlabel: label, tcontent: content, nlabel: '', ncontent: '' }, toast: `已新建：${label}`, refresh: true }
      },
      savecfg: (scope, event) => {
        const v = fieldVal(event)
        saveConfig({ department: v.department, doctor: v.doctor, mrprefix: v.mrprefix, needReview: !!v.needReview })
        return { toast: '设置已保存', refresh: true }
      },
      gosession: () => ({ open: 'panel:session-patient' }),
    },
  })
}

// ---------- 病人库（并入「本对话」面板，不再单独占一个胶囊） ----------
let libOpen = false        // 本对话面板里的病人库：展开 / 收起
let libQuery = ''          // 病人库搜索词
let docOpen = ''           // 当前病历里正在看的那一条（条目 id）
let docEditing = false     // 是否展开编辑表单
let docAppending = false   // 是否展开续写表单
let docNewOpen = false     // 是否展开「新建一条」
let askDelEntry = ''       // 哪一条在等删除确认
let qcCache = { pid: '', at: 0, data: null }  // 上一次质控结果，按病人 id 记

// 当前病历：按入院病历顺序列出这一位病人的文书，可预览、可改、可续写，底部是质控
function currentRecordNodes(scope, p, pid) {
  const children = []
  const allEntries = viewEntries(p, pid)
  const view = admissionView(p, allEntries)
  const entries = view.entries
  const collapsed = view.hidden.length
  const filtered = allEntries.length - entries.length - collapsed
  children.push({ type: 'divider' })
  children.push(sectionLabel(`当前病历（${entries.length} 条）`))
  if (filtered > 0 || collapsed > 0) {
    const notes = []
    if (filtered > 0) notes.push(`已按本次住院区间筛掉 ${filtered} 条旧住院记录`)
    if (collapsed > 0) notes.push(`同类重复去重 ${collapsed} 条（只留最新）`)
    children.push(caption('自动整理：' + notes.join('；') + '。'))
  }
  children.push(caption('写什么就自动出一条：正文第一行是标题，插件按标题认出是哪类文书，再按病历顺序排；同一类可以多条，比如每天一次血液透析记录。'))

  if (entries.length) {
    children.push({ type: 'list', items: entries.slice(0, 40).map(e => ({
      title: `${e.label}`,
      subtitle: `${e.day} · ${e.chars} 字${e.fromRecord ? ' · 自动抓取' : ''}${!e.fromRecord && e.updated ? ' · 改于 ' + fmt(e.updated) : ''}`,
      trailing: '看全文',
      tone: e.type === 'other' ? 'warn' : undefined,
      action: { id: 'openentry', args: { id: e.id } },
    })) })
    if (entries.length > 40) children.push(caption(`只列前 40 条（共 ${entries.length} 条），其余仍在病历文书.json 里。`))
  } else {
    children.push({ type: 'callout', tone: 'info', text: '还没有任何文书。点下面「新建一条」，写完保存它自己就成一条。' })
  }

  children.push({ type: 'actions', items: [
    { label: docNewOpen ? '收起新建' : '新建一条', action: 'newentry', icon: 'plus', style: docNewOpen ? undefined : 'primary' },
  ] })
  if (docNewOpen) {
    children.push({ type: 'form', submitLabel: '保存成一条', submit: 'saveentry', children: [
      input('类型（可留空，插件按正文标题自动认）', 'data.newlabel', { placeholder: '如 血液透析记录 / 阶段小结' }),
      input('正文（第一行写标题，如「血液透析记录」）', 'data.newcontent', {
        multiline: true, maxLines: 14, maxLength: 2000, required: true, value: '',
      }),
    ] })
    children.push(caption('正文里写「记录时间：2026-12-07 09:00」就按这个时间算；没写就按今天。超过 2000 字保存后再用「续写」补。'))
  }

  const opened = docOpen ? getEntryAny(pid, docOpen) : null
  if (docOpen && !opened) docOpen = ''
  if (opened) {
    const isRec = !!opened.fromRecord
    children.push({ type: 'divider' })
    children.push({ type: 'text', text: `预览：${opened.label} · ${opened.day}${isRec ? '（病程台账自动抓取，只读）' : ''}`, style: { weight: 'bold' } })
    children.push({ type: 'codeBlock', code: opened.content, language: 'markdown' })
    if (isRec) {
      children.push({ type: 'actions', items: [
        { label: '关闭', action: 'closedoc' },
      ] })
    } else {
      children.push({ type: 'actions', items: [
        { label: docEditing ? '正在编辑' : '编辑正文', action: 'editdoc', icon: 'note', style: docEditing ? undefined : 'primary' },
        { label: docAppending ? '正在续写' : '续写', action: 'appenddoc', icon: 'plus' },
        { label: '删除', action: 'askdelentry' },
        { label: '关闭', action: 'closedoc' },
      ] })
      if (docEditing) {
        children.push({ type: 'form', submitLabel: '保存这一条', submit: 'saveentryedit', children: [
          input(`${opened.label}正文（最多 2000 字，旧稿留 10 版）`, 'data.doccontent', {
            multiline: true, maxLines: 14, maxLength: 2000, required: true,
            value: opened.content.slice(0, 2000),
          }),
        ] })
        children.push(caption(`现在 ${opened.chars} 字。超过 2000 字的部分用「续写」追加，不会丢。`))
      }
      if (docAppending) {
        children.push({ type: 'form', submitLabel: '追加到末尾', submit: 'appendentryok', children: [
          input('追加内容（最多 2000 字，接在正文最后）', 'data.docappend', { multiline: true, maxLines: 8, maxLength: 2000, required: true }),
        ] })
      }
      if (askDelEntry === opened.id) {
        children.push({ type: 'callout', tone: 'warn', text: `确认删掉「${opened.label} ${opened.day}」这一条？正文和 10 版旧稿一起删，不能恢复。` })
        children.push({ type: 'actions', items: [
          { label: '确认删除', action: 'delentry' },
          { label: '不删了', action: 'canceldelentry' },
        ] })
      }
    }
  }

  let tpls = []
  try { tpls = listTemplates() } catch { tpls = [] }
  if (tpls.length) {
    children.push({ type: 'divider' })
    children.push(sectionLabel('按模板生成一条'))
    children.push(caption('点一份模板，把写作指令插进输入框（不自动发送）；模型写完后回到这里点「新建一条」粘进去，类型会自动认出来。'))
    children.push({ type: 'actions', items: tpls.slice(0, 6).map(t => ({ label: t.label, action: 'tplgen', args: { id: t.id } })) })
    if (tpls.length > 6) children.push(caption(`还有 ${tpls.length - 6} 份模板，在「模板库」里都能用。`))
  }

  children.push({ type: 'divider' })
  children.push(sectionLabel('病例质控'))
  children.push(caption(`依据 ${QC_SOURCE} 的住院病历评分细则，只核病历文本里查得到的条款；首页、知情同意、护理文书这些拿不到原件的不给默认满分。`))
  children.push({ type: 'actions', items: [
    { label: qcCache.pid === pid && qcCache.data ? '按标准重新质控' : '按标准质控', action: 'qcrun', icon: 'shield', style: 'primary' },
  ] })
  if (qcCache.pid === pid && qcCache.data) {
    const qc = qcCache.data
    children.push({ type: 'callout', tone: qc.pass ? 'good' : 'warn', text: `结论：${qc.level}${qc.pass ? '（合格病历）' : '（不合格病历）'} · 可核 ${qc.assessable} 分扣 ${qc.deduct} 分 · 丙级 ${qc.bing} 项 / 乙级 ${qc.yi} 项` })
    children.push({ type: 'codeBlock', code: qcText(qc), language: 'text' })
  } else {
    children.push({ type: 'callout', tone: 'info', text: '点上面的按钮，质控细项会显示在这个框里。' })
  }
  return children
}

function patientLibraryNodes(scope, forceOpen) {
  const sid = (scope && scope.sessionId) || ''
  const all = listPatients()
  const boundId = sid ? boundPatient(sid) : ''
  const nodes = []
  nodes.push({ type: 'divider' })
  nodes.push(sectionLabel(`病人库（共 ${all.length} 位）`))
  nodes.push(caption('点一位病人，就把他绑定到本对话；写病历、录医嘱都用他的资料。'))
  if (!libOpen && !forceOpen) {
    nodes.push(actionBtn(`展开病人库${boundId ? '（换人/新建）' : ''}`, 'libopen'))
    return nodes
  }
  const q = libQuery
  nodes.push({ type: 'form', submitLabel: q ? '重新搜索' : '搜索', submit: 'libsearch', children: [
    input('搜索（姓名 / 床号 / 主诊断）', 'data.q', { value: q, placeholder: '如：张三 / 14 / 透析' }),
  ] })
  if (q) nodes.push(caption(`正在按「${q}」筛选；点「重新搜索」留空可看全部。`))
  const shown = all.filter(x => matchPatient(x, q))
  if (!all.length) {
    nodes.push({ type: 'emptyState', title: '还没有病人', message: '用下面的表单新建第一位，或在对话里把病历发给我识别。' })
  } else if (!shown.length) {
    nodes.push({ type: 'emptyState', title: `没有匹配「${q}」的病人`, message: '换个关键词，或清空搜索看全部。' })
    nodes.push(actionBtn('清空搜索', 'libclear'))
  } else {
    nodes.push({ type: 'list', id: 'liblist', items: shown.slice(0, 30).map(x => ({
      id: String(x.id),
      title: `${x.name || '（无姓名）'}${x.sex ? ' · ' + x.sex : ''}${x.age ? ' ' + x.age + '岁' : ''}`,
      subtitle: [x.bed ? x.bed + '床' : '', x.diagnosis ? clip(x.diagnosis, 20) : '主诊断待补充'].filter(Boolean).join(' · '),
      trailing: x.id === boundId ? '已绑定' : '点开绑定',
      tone: x.id === boundId ? 'info' : undefined,
      action: { id: 'libopenone', args: { id: String(x.id) } },
    })) })
    if (shown.length > 30) nodes.push(caption(`只列前 30 位（共 ${shown.length} 位），用上面的搜索缩小范围。`))
  }
  nodes.push({ type: 'divider' })
  nodes.push(sectionLabel('新建病人'))
  nodes.push({ type: 'form', submitLabel: '保存病人', submit: 'libcreate', children: [
    input('姓名（必填）', 'data.lname', { placeholder: '如：张三' }),
    input('性别', 'data.lsex', { placeholder: '男 / 女' }),
    input('年龄', 'data.lage', { placeholder: '如：46' }),
    input('床号', 'data.lbed', { placeholder: '如：14' }),
    input('主诊断', 'data.ldiag', { placeholder: '如：慢性肾脏病5期' }),
  ] })
  nodes.push({ type: 'divider' })
  nodes.push(sectionLabel('删除病人（移进回收站，可找回）'))
  if (askDeletePatient) {
    const dp = getPatient(askDeletePatient)
    nodes.push({ type: 'callout', tone: 'warn', text: `确认把 ${dp ? dp.name : askDeletePatient} 移进回收站？档案和病程都不删，只是移走。` })
    nodes.push({ type: 'actions', items: [
      { label: '确认删除', action: 'libdeldo', style: 'primary' },
      { label: '取消', action: 'libdelcancel' },
    ] })
  } else if (all.length) {
    nodes.push({ type: 'form', submitLabel: '准备删除', submit: 'libaskdel', children: [
      input('选择病人', 'data.pid', { options: all.slice(0, 60).map(x => ({ label: `${x.name || '（无姓名）'}${x.bed ? ' · ' + x.bed + '床' : ''}`, value: x.id })) }),
    ] })
  } else {
    nodes.push(caption('还没有病人可删。'))
  }
  if (!forceOpen) nodes.push(actionBtn('收起病人库', 'libclose'))
  return nodes
}

// ---------- 本对话级面板：病人信息 / 素材库 ----------
function sessionPatient(scope) {
  const sid = (scope && scope.sessionId) || ''
  if (!sid) return { sid, pid: currentPatientId, bound: false, patient: getPatient(currentPatientId) }
  const bound = boundPatient(sid)
  if (bound) currentPatientId = bound
  return { sid, pid: bound || '', bound: !!bound, patient: bound ? getPatient(bound) : null }
}

function kb(n) {
  const v = Number(n) || 0
  return v > 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`
}

function registerSessionPanels(ctx) {
  // ---- 本对话病人 ----
  registerGoPanel(ctx.dshGo, 'session-patient', {
    view: (scope, caps) => {
      const sp = sessionPatient(scope)
      const p = sp.patient
      const cfg = loadConfig() || {}
      const children = []
      if (!p) {
        children.push({ type: 'emptyState', title: '本对话还没有病人', message: '把病历（或它的照片对应的文字）发到对话里，点下面「从对话自动绑定」即可；也可以直接在下面的病人库里点人。' })
        children.push({ type: 'text', text: '自动绑定：识别对话里写的姓名、性别、年龄、床号、主诊断，建档并绑定本对话，同时改标题。', tone: 'muted', style: { size: 'caption' } })
        children.push(actionBtn('从对话自动绑定', 'gobind', true))
        // 病人库直接放在本对话面板里，胶囊不再单独给病人库留一格
        children.push(...patientLibraryNodes(scope, true))
        return { v: 2, type: 'stack', title: '病案', children }
      }
      if (autoBindOpen) {
        children.push({ type: 'text', text: '从病历原文自动绑定（姓名 + 性别/年龄/床号/主诊断）', style: { weight: 'bold' } })
        children.push({ type: 'form', submitLabel: '识别并绑定', submit: 'autobind', children: [
          input('病历原文', 'data.raw', { multiline: true, maxLines: 8, placeholder: '直接粘首次病程记录/入院记录正文，含「姓名：王恒平 … 床号：14 … 诊断：…」' }),
        ] })
        children.push(actionBtn('收起', 'goaway'))
        children.push({ type: 'divider' })
      }
      const orders = loadOrders(sp.pid)
      const labs = labRecords(sp.pid)
      const mats = listMaterials(sp.pid)
      const recs = (p.records || '').match(/^## \d{4}-\d{2}-\d{2}[^\n]*$/gm) || []
      children.push({ type: 'callout', tone: 'good', text: `本对话绑定 ${p.name}；标题 ${autoTitle(p) || '—'}。下面所有内容都只属于这个病人。` })
      // 录入的信息：只列有值的字段，空的在下面提示补
      const editable = ['name', 'sex', 'age', 'bed', 'diagnosis']
      const shown = editable.filter(k => String(p[k] || '').trim())
      const missing = editable.filter(k => !String(p[k] || '').trim() && k !== 'note')
      children.push({ type: 'keyValue', items: shown.length
        ? shown.map(k => [FIELD_LABEL[k] || k, String(p[k]).trim()])
        : [['已录入', '（还没有信息，请在下面表单里填写后保存）']] })
      if (missing.length) children.push({ type: 'callout', tone: 'warn', text: `还有 ${missing.map(k => FIELD_LABEL[k] || k).join('、')} 没填（在下方表单里补），补全后对话标题更准确。` })
      children.push({ type: 'text', text: `医嘱 ${orders.filter(o => !o.stopped).length} 条在用 · 检验检查 ${labs.length} 次 · 素材 ${mats.length} 个 · 病程 ${recs.length} 条`, tone: 'muted', style: { size: 'caption' } })

      // 素材单独一个面板：这里只做入口，拍照/相册录入都在素材库面板里
      children.push({ type: 'actions', items: [
        { label: `本对话素材库（${mats.length}）`, action: 'gomats', icon: 'folder', style: 'primary' },
      ] })
      children.push({ type: 'text', text: '照片、检查单、病历照片的拍照与相册录入都在「素材」里，和病人信息分开。', tone: 'muted', style: { size: 'caption' } })

      // 可编辑的基本信息
      children.push({ type: 'text', text: '编辑基本信息（改完点保存，对话标题会同步）', style: { weight: 'bold' } })
      const pend = takePending(sp.pid)
      if (pend) {
        const filled = PATIENT_FIELDS.filter(k => pend.data[k] && !p[k])
        if (filled.length) children.push({ type: 'callout', tone: 'good', text: `对话里识别到 ${filled.map(k => FIELD_LABEL[k] || k).join('、')}，已填进表单；核对后保存。` })
      }
      children.push({ type: 'form', submitLabel: '保存基本信息', submit: 'saveinfo', children: [
        input('姓名', 'data.name', { value: pendVal(pend, p, 'name'), required: true }),
        input('性别', 'data.sex', { value: pendVal(pend, p, 'sex'), placeholder: '男 / 女' }),
        input('年龄', 'data.age', { value: pendVal(pend, p, 'age'), placeholder: '如：74' }),
        input('床号', 'data.bed', { value: pendVal(pend, p, 'bed'), placeholder: '如：14' }),
        input('主诊断', 'data.diagnosis', { value: pendVal(pend, p, 'diagnosis'), placeholder: '如：慢性肾脏病5期' }),
      ] })

      // 当前病历：按标准病历顺序把这一位的文书排开，逐条可预览可改，底部是质控
      children.push(...currentRecordNodes(scope, p, sp.pid))

      // 病人库：换人、新建都在本对话面板里完成
      children.push(...patientLibraryNodes(scope, false))

      // 医嘱：默认只列清单，点「录入」才展开表单，避免一进面板就是一屏输入框
      const live = orders.filter(o => !o.stopped)
      children.push({ type: 'divider' })
      children.push(sectionLabel(`医嘱（在用 ${live.length} 条 / 共 ${orders.length} 条）`))
      if (orders.length) {
        children.push({ type: 'list', items: orders.slice(0, 12).map(o => ({
          title: clip(String(o.content).replace(/\n/g, ' '), 40),
          subtitle: `${o.day} · ${o.kind}${o.doctor ? ' · ' + o.doctor : ''}`,
          trailing: o.stopped ? '已停' : '在用',
          tone: o.stopped ? undefined : 'info',
        })) })
        if (orders.length > 12) children.push(caption(`只列最近 12 条，共 ${orders.length} 条。`))
      } else {
        children.push(caption('还没有医嘱。'))
      }
      if (openForm === 'order') {
        children.push({ type: 'form', submitLabel: '录入医嘱', submit: 'addorder', children: [
          input('类型', 'data.kind', { options: ['长期', '临时'], value: '长期' }),
          input('日期', 'data.day', { value: today() }),
          input('内容', 'data.content', { multiline: true, maxLines: 4 }),
          input('开嘱医师', 'data.doctor', { value: cfg.doctor || '' }),
        ] })
        if (live.length) {
          children.push({ type: 'form', submitLabel: '停止医嘱', submit: 'stoporder', children: [
            input('选择要停止的医嘱', 'data.orderId', { options: live.slice(0, 20).map(o => ({ label: clip(String(o.content).replace(/\n/g, ' '), 28), value: o.id })) }),
          ] })
        }
        children.push(actionBtn('收起录入', 'foldform'))
      } else {
        children.push(actionBtn(live.length ? '录入新医嘱 / 停止某条' : '录入医嘱', 'openorder'))
      }

      // 检验检查
      children.push({ type: 'divider' })
      children.push(sectionLabel(`检验检查（${labs.length} 次）`))
      if (labs.length) {
        children.push({ type: 'list', items: labs.slice(0, 12).map(l => ({
          title: `${l.day} · ${l.kind}`,
          subtitle: clip(String(l.items).replace(/\n/g, ' '), 44),
        })) })
      } else {
        children.push(caption('还没有检验检查记录。'))
      }
      if (openForm === 'lab') {
        children.push({ type: 'form', submitLabel: '保存结果', submit: 'addlab', children: [
          input('类型', 'data.kind', { options: ['检验', '检查'], value: '检验' }),
          input('日期', 'data.day', { value: today() }),
          input('结果', 'data.items', { multiline: true, maxLines: 4, placeholder: '血肌酐 312 μmol/L，尿素氮 18.2 mmol/L' }),
          input('备注', 'data.note', { placeholder: '如：较上次升高' }),
        ] })
        children.push(actionBtn('收起录入', 'foldform'))
      } else {
        children.push(actionBtn('录一次检验 / 检查', 'openlab'))
      }

      // 病程
      children.push({ type: 'divider' })
      children.push(sectionLabel(`病程记录（${recs.length} 条，显示末尾）`))
      children.push({ type: 'codeBlock', code: String(p.records || '').split('\n').slice(-30).join('\n') || '（暂无）', language: 'markdown' })
      if (openForm === 'record') {
        children.push({ type: 'form', submitLabel: '追加病程', submit: 'addrecord', children: [
          input('日期', 'data.day', { value: today(), placeholder: 'YYYY-MM-DD' }),
          input('内容', 'data.text', { multiline: true, maxLines: 6 }),
        ] })
        children.push(actionBtn('收起录入', 'foldform'))
      } else {
        children.push(actionBtn('追加一条病程', 'openrecord'))
      }

      // 新病历：本人资料 + 共用模板
      children.push({ type: 'divider' })
      children.push({ type: 'text', text: '写新病历（本病人资料 + 全体共用的模板 → 插入输入框，不自动发送）', style: { weight: 'bold' } })
      const tpls = listTemplates()
      if (tpls.length) {
        const cur = tpls.find(t => t.id === currentTemplateId) || tpls[0]
        children.push({ type: 'keyValue', items: [['按共用模板生成', `${cur.label}（共 ${tpls.length} 份模板）`]] })
        children.push({ type: 'form', submitLabel: '生成病历', submit: 'build', children: [
          input('模板', 'data.tpl', { options: tpls.map(t => ({ label: t.label, value: t.id })), value: (cur && cur.id) || '' }),
        ] })
      } else {
        children.push({ type: 'callout', tone: 'warn', text: '还没有病历模板。模板是所有对话共用的，先到「模板」按钮里新建一份。' })
      }
      children.push({ type: 'actions', items: [
        { label: '模板库', action: 'gotpl', icon: 'book' },
        { label: '病人库', action: 'libopen', icon: 'user' },
      ] })
      children.push({ type: 'text', text: `数据目录：${p.dir}`, tone: 'muted' })
      return { v: 2, type: 'stack', title: `病案 · ${p.name}`, children }
    },
    data: (scope, emit) => {
      const sp = sessionPatient(scope)
      const p = sp.patient || {}
      const pend = pendingProfile && (!pendingProfile.at || Date.now() - pendingProfile.at < 2 * 3600 * 1000) ? pendingProfile : null
      const val = (k) => {
        const own = p[k] === undefined || p[k] === null ? '' : String(p[k])
        if (own) return own
        const pd = (pend && pend.data) || {}
        return String(pd[k] === undefined || pd[k] === null ? '' : pd[k])
        return ''
      }
      let tplDefault = ''
      try { const l = listTemplates(); tplDefault = (l[0] && l[0].id) || '' } catch {}
      // 当前病历的编辑框也要推初值：App 里 bind 的值优先于组件上的 value
      let docBody = ''
      try {
        const e2 = docOpen ? getEntry(sp.pid, docOpen) : null
        docBody = e2 && e2.content ? e2.content.slice(0, 2000) : ''
      } catch { docBody = '' }
      emit({
        bound: sp.bound,
        q: libQuery,
        name: val('name'),
        sex: val('sex'),
        age: val('age'),
        bed: val('bed'),
        diagnosis: val('diagnosis'),
        day: today(),
        tpl: tplDefault,
        doccontent: docBody,
        docappend: '',
        newlabel: '',
        newcontent: '',
      })
      return () => {}
    },
    actions: {
      newentry: () => {
        docNewOpen = !docNewOpen
        docEditing = false
        docAppending = false
        return { toast: docNewOpen ? '在下面写正文，保存就成一条' : '已收起新建', refresh: true }
      },
      saveentry: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        const v = fieldVal(event)
        const text = String(fieldLike(v, ['newcontent', 'content', '正文']) || '')
        const label = String(fieldLike(v, ['newlabel', 'label', '类型']) || '').trim()
        if (!text.trim()) { dumpForm(event, 'saveentry'); return { toast: '正文是空的，没有保存' } }
        const r = saveEntry(id, { content: text, label })
        if (r.error) return { toast: r.error }
        docNewOpen = false
        docOpen = r.entryId || ''
        askDelEntry = ''
        qcCache = { pid: '', at: 0, data: null }
        return { toast: `已存成一条：${r.label}（${r.chars} 字）`, refresh: true }
      },
      openentry: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        // 真机 DSH Go 参数可能包成 JSON 字符串 / 多套一层 data·args·value，用统一解析而非只认 event.args.id
        const g = argOf(event)
        const entryId = String(g.id || (event && event.id) || '').trim()
        const e = getEntryAny(id, entryId)
        if (!e) return { toast: '这一条找不到了，可能已经删掉' }
        docOpen = entryId
        docEditing = false
        docAppending = false
        askDelEntry = ''
        return { toast: `已打开：${e.label}（${e.chars} 字）${e.fromRecord ? '，自动抓取只读' : ''}`, refresh: true }
      },
      closedoc: () => {
        docOpen = ''
        docEditing = false
        docAppending = false
        askDelEntry = ''
        return { refresh: true }
      },
      editdoc: () => {
        if (!docOpen) return { toast: '先点上面某一条' }
        docEditing = !docEditing
        docAppending = false
        return { toast: docEditing ? '编辑框在下面，改完点保存' : '已收起编辑框', refresh: true }
      },
      appenddoc: () => {
        if (!docOpen) return { toast: '先点上面某一条' }
        docAppending = !docAppending
        docEditing = false
        return { toast: docAppending ? '续写框在下面，写的内容接在正文末尾' : '已收起续写框', refresh: true }
      },
      saveentryedit: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        if (!docOpen) return { toast: '先点上面某一条' }
        const curE = getEntryAny(id, docOpen)
        if (curE && curE.fromRecord) return { toast: '自动抓取的病程只读，请在病程台账里改' }
        const v = fieldVal(event)
        const text = String(fieldLike(v, ['doccontent', 'content', '正文']) || '')
        if (!text.trim()) { dumpForm(event, 'saveentryedit'); return { toast: '正文是空的，没有保存' } }
        const r = saveEntry(id, { entryId: docOpen, content: text })
        if (r.error) return { toast: r.error }
        docEditing = false
        qcCache = { pid: '', at: 0, data: null }
        return { toast: `已保存 ${r.label}（${r.chars} 字）`, refresh: true }
      },
      appendentryok: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        if (!docOpen) return { toast: '先点上面某一条' }
        const v = fieldVal(event)
        const add = String(fieldLike(v, ['docappend', 'append', '追加内容']) || '').trim()
        if (!add) return { toast: '追加内容是空的' }
        const cur = getEntryAny(id, docOpen)
        if (!cur) return { toast: '这一条找不到了' }
        if (cur.fromRecord) return { toast: '自动抓取的病程只读，请在病程台账里改' }
        const merged = cur.content.replace(/\s+$/, '') + '\n\n' + add
        const r = saveEntry(id, { entryId: docOpen, content: merged })
        if (r.error) return { toast: r.error }
        docAppending = false
        qcCache = { pid: '', at: 0, data: null }
        return { toast: `已追加，${r.label}现在 ${r.chars} 字`, refresh: true }
      },
      askdelentry: () => {
        if (!docOpen) return { toast: '先点上面某一条' }
        askDelEntry = docOpen
        return { toast: '再点一次下面「确认删除」才会真删', refresh: true }
      },
      canceldelentry: () => {
        askDelEntry = ''
        return { toast: '没有删', refresh: true }
      },
      delentry: (scope) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        if (!docOpen) return { toast: '先点上面某一条' }
        const e = getEntryAny(id, docOpen)
        if (e && e.fromRecord) return { toast: '自动抓取的病程只读，请在病程台账里改' }
        const r = deleteEntry(id, docOpen)
        if (r.error) return { toast: r.error }
        docOpen = ''
        docEditing = false
        docAppending = false
        askDelEntry = ''
        qcCache = { pid: '', at: 0, data: null }
        return { toast: `已删除「${e ? e.label : '这一条'}」，还剩 ${r.count} 条`, refresh: true }
      },
      tplgen: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        const g = argOf(event)
        const tplId = String(g.id || g.tpl || (event && event.id) || '').trim()
        if (!tplId) return { toast: '没选模板' }
        const r = buildDoc(id, tplId, 6000)
        if (r.error) return { toast: r.error }
        return { insert: r.text, toast: `已把「${r.label}」的写作指令插进输入框` }
      },
      qcrun: (scope) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没绑定病人' }
        const qc = runQC(id)
        if (qc.error) return { toast: qc.error }
        qcCache = { pid: id, at: Date.now(), data: qc }
        return { toast: `质控完成：${qc.level}，查出 ${qc.issues.length} 条问题`, refresh: true }
      },
      saveinfo: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        pendingProfile = null
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        // 表单没提交的字段用已有资料补上，避免把过敏史/诊断等清空
        const prev = getPatient(id) || {}
        for (const k of PATIENT_FIELDS) if (v[k] === undefined || v[k] === '') v[k] = prev[k] || ''
        const r = savePatient({ ...v, id })
        if (r.error) return { toast: r.error }
        const sid = (scope && scope.sessionId) || ''
        const t = sid ? syncTitle(liveCtx, sid, r.id) : { ok: false }
        const p2 = getPatient(r.id) || {}
        const patch2 = { name: String(p2.name || ''), sex: String(p2.sex || ''), age: String(p2.age || ''), bed: String(p2.bed || ''), diagnosis: String(p2.diagnosis || '') }
        return { toast: t.ok ? '已保存，标题已同步' : '已保存病人信息', patch: patch2, refresh: true }
      },
      addorder: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const r = addOrder(id, v)
        return r.error ? { toast: r.error } : { toast: `已录入${v.kind || '长期'}医嘱`, refresh: true }
      },
      stoporder: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const orderId = String(v.orderId || argOf(event).orderId || '')
        if (!orderId) return { toast: '没拿到要停止的医嘱编号，请在下拉框里重新选一次' }
        const r = stopOrder(id, orderId)
        return r.error ? { toast: r.error } : { toast: '已停止这条医嘱', refresh: true }
      },
      addlab: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const r = addLab(id, v)
        return r.error ? { toast: r.error } : { toast: `已保存${v.kind || '检验'}结果`, refresh: true }
      },
      addrecord: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const r = appendRecord(id, v.date || v.day, v.text || v.content)
        return r.error ? { toast: r.error } : { toast: `已追加 ${r.day} 病程`, refresh: true }
      },
      build: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        let tplId = String(v.tpl || '')
        if (!tplId) { try { const l = listTemplates(); tplId = (l[0] && l[0].id) || '' } catch {} }
        const r = buildDoc(id, tplId, 6000)
        return r.error ? { toast: r.error } : { insert: r.text, toast: `已插入：${r.label}` }
      },
      golist: () => ({ open: 'panel:session-patient', toast: '病人库在「病案」里，点「展开病人库」即可' }),
      // ---- 内嵌病人库 ----
      libopen: () => { libOpen = true; return { refresh: true } },
      libclose: () => { libOpen = false; return { toast: '已收起病人库', refresh: true } },
      libsearch: (scope, event) => {
        const v = fieldVal(event)
        libQuery = String(fieldLike(v, ['q', 'query', '搜索']) || '').trim()
        libOpen = true
        return { patch: { q: libQuery }, toast: libQuery ? `已按「${libQuery}」筛选` : '已显示全部病人', refresh: true }
      },
      libclear: () => { libQuery = ''; libOpen = true; return { patch: { q: '' }, toast: '已清空搜索', refresh: true } },
      libopenone: (scope, event) => {
        const id = String(argOf(event).id || '')
        if (!id || !getPatient(id)) return { toast: '找不到这位病人，列表可能刚变过', refresh: true }
        const sid = (scope && scope.sessionId) || ''
        if (sid) bindSession(sid, id)
        currentPatientId = id
        pendingProfile = null
        const p2 = getPatient(id) || {}
        let tip = sid ? `本对话已绑定 ${p2.name || ''}` : `已打开 ${p2.name || ''}`
        if (sid) {
          const t = syncTitle(liveCtx, sid, id)
          if (t.ok) tip = `已绑定并把标题改为 ${autoTitle(p2)}`
          else if (p2.diagnosis) tip = '已绑定；标题需在对话列表长按重命名'
        }
        return { open: 'panel:session-patient', toast: tip.slice(0, 60), refresh: true }
      },
      libaskdel: (scope, event) => {
        const v = fieldVal(event)
        const id = String(v.pid || v.id || '').trim()
        if (!id) return { toast: '先在下拉框里选一位病人' }
        if (!getPatient(id)) return { toast: '找不到这位病人，列表可能刚变过', refresh: true }
        askDeletePatient = id
        return { refresh: true }
      },
      libdelcancel: () => { askDeletePatient = ''; return { toast: '已取消', refresh: true } },
      libdeldo: (scope) => {
        if (!askDeletePatient) return { toast: '没有待删除的病人', refresh: true }
        const id = askDeletePatient
        const p0 = getPatient(id) || {}
        const r = deletePatient(id)
        askDeletePatient = ''
        if (r.error) return { toast: r.error, refresh: true }
        const sid = (scope && scope.sessionId) || ''
        const wasBound = sid && boundPatient(sid) === id
        if (wasBound) bindSession(sid, '')
        const tip = `已把 ${p0.name || id} 移进回收站${wasBound ? '，本对话已解绑' : ''}，可从 回收站 找回`
        return { toast: tip.slice(0, 80), refresh: true }
      },
      libcreate: (scope, event) => {
        const v = fieldVal(event)
        const name = String(v.lname || v.name || '').trim()
        if (!name) return { toast: '请填写姓名' }
        // 新建表单用 l 前缀字段，避免和「编辑基本信息」表单同名串值
        const form = {
          name,
          sex: v.lsex !== undefined ? v.lsex : (v.sex || ''),
          age: v.lage !== undefined ? v.lage : (v.age || ''),
          bed: v.lbed !== undefined ? v.lbed : (v.bed || ''),
          diagnosis: v.ldiag !== undefined ? v.ldiag : (v.diagnosis || ''),
        }
        const r = savePatient(form)
        if (r.error) return { toast: r.error }
        const sid = (scope && scope.sessionId) || ''
        if (sid && r.id) {
          bindSession(sid, r.id)
          currentPatientId = r.id
          pendingProfile = null
          syncTitle(liveCtx, sid, r.id)
        }
        const p2 = getPatient(r.id) || {}
        return { patch: { name: String(p2.name || ''), sex: String(p2.sex || ''), age: String(p2.age || ''), bed: String(p2.bed || ''), diagnosis: String(p2.diagnosis || '') }, toast: `已新建并绑定：${name}`, refresh: true }
      },
      gotpl: () => ({ open: 'panel:templates' }),
      gomats: () => ({ open: 'panel:session-materials' }),
      openorder: () => { openForm = 'order'; return { refresh: true } },
      openlab: () => { openForm = 'lab'; return { refresh: true } },
      openrecord: () => { openForm = 'record'; return { refresh: true } },
      foldform: () => { openForm = ''; return { refresh: true } },
      goaway: () => { autoBindOpen = false; return { refresh: true } },
      gobind: () => { autoBindOpen = true; return { refresh: true, toast: '把病历文字粘到下面的框里' } },
      // 自动绑定：给一段病历原文（或 JSON），直接认出病人、建档、绑定本对话、改标题
      autobind: (scope, event) => {
        const v = fieldVal(event)
        const sid = (scope && scope.sessionId) || ''
        let data = parseProfile(v.json || v.raw || '').data || sniffProfile(v.json || v.raw || v.text || '')
        if (!data || !data.name) return { toast: '没从这段内容里认出姓名，先在下面表单里填' }
        const r = upsertProfile(data)
        if (r.error) return { toast: r.error }
        if (sid) bindSession(sid, r.id)
        setPending(r.id, data)
        const p = getPatient(r.id) || {}
        let tip = r.created ? `已建档并绑定 ${p.name}` : `已绑定 ${p.name}`
        if (sid) {
          const t = syncTitle(liveCtx, sid, r.id)
          if (t.ok) tip += `，标题 ${autoTitle(p)}`
        }
        if (r.filled && r.filled.length) tip += `；写入 ${r.filled.length} 项`
        autoBindOpen = false
        return { open: 'panel:session-patient', toast: tip.slice(0, 80) }
      },
    },
  })

  // ---- 本对话素材库 ----
  registerGoPanel(ctx.dshGo, 'session-materials', {
    view: (scope, caps) => {
      const sp = sessionPatient(scope)
      const p = sp.patient
      const children = []
      if (!p) {
        children.push({ type: 'emptyState', title: '本对话还没有病人', message: '绑定病人后，这里的照片、检查单、病历照片、医嘱、检验、病程都只属于这位病人。' })
        children.push(actionBtn('去病人库', 'golist', true))
        return { v: 2, type: 'stack', title: '本对话素材库', children }
      }
      const mats = listMaterials(sp.pid)
      const orders = loadOrders(sp.pid)
      const labs = labRecords(sp.pid)
      const recs = (p.records || '').match(/^## \d{4}-\d{2}-\d{2}[^\n]*$/gm) || []
      const byKind = k => mats.filter(m => m.kindLabel === k)
      children.push({ type: 'callout', tone: 'info', text: `${p.name} · ${p.bed ? p.bed + '床 ' : ''}${p.diagnosis || '诊断待补充'}。资料和素材只属于本对话；病历模板是所有对话共用的一份。` })
      children.push({ type: 'keyValue', items: [
        ['文字素材', `${mats.length} 条（盘点：${byKind('检查单').length}/${byKind('检验').length}/${byKind('病历照片').length}/${byKind('口述/照片').length}）`],
        ['医嘱', `${orders.filter(o => !o.stopped).length} 条在用 · 共 ${orders.length} 条`],
        ['检验检查', `${labs.length} 次`],
        ['病程', `${recs.length} 条`],
      ] })
      children.push({ type: 'callout', tone: 'info', text: '在对话里直接拍照或发图给大模型：它整理归纳后，会按类别写进这里（检查单、检验单、病历照片、医嘱、口述）。图片不保存，只留文字。' })
      if (!mats.length) {
        children.push({ type: 'emptyState', title: '还没有素材', message: '在对话里发一张检查单照片试试，或用手工补录在下面填一条。' })
      } else {
        children.push({ type: 'text', text: `文字素材（${mats.length} 条，新的在前；点一行选中后可删除）`, style: { weight: 'bold' } })
        children.push({ type: 'list', items: mats.slice(0, 30).map((m, i) => ({
          title: `${m.kindLabel} · ${m.title || m.time}`,
          subtitle: `${m.time} · ${clip(String(m.body).replace(/\n/g, ' '), 46)}`,
          icon: 'document',
          action: { id: 'pickmaterial', args: { idx: i } },
        })) })
        if (selectedMaterial !== '') {
          children.push({ type: 'actions', items: [{ label: `删除第 ${Number(selectedMaterial) + 1} 条`, action: 'delmaterial' }] })
        }
        const shown = mats[Number(selectedMaterial)]
        if (shown) {
          children.push({ type: 'codeBlock', code: `【${shown.kindLabel}】${shown.title}\n${shown.time}\n\n${shown.body}`, language: 'text' })
        }
      }
      // 录入区都收成可展开的：默认只看素材清单，需要哪个再点开
      children.push({ type: 'divider' })
      children.push(sectionLabel('补录 / 归档'))
      const matActions = [
        { label: '手工补录一条素材', action: 'openmanual', icon: 'plus' },
        { label: '归档模型整理的 JSON', action: 'openintake', icon: 'upload' },
        { label: '生成病历', action: 'openbuild', icon: 'document' },
      ]
      if (!matForm) children.push({ type: 'actions', items: matActions })
      if (matForm === 'manual') {
        children.push({ type: 'form', submitLabel: '保存素材', submit: 'savemanual', children: [
          input('类别', 'data.kind', { options: ['检查单', '检验单', '病历照片', '医嘱单', '口述'], value: '检查单' }),
          input('标题', 'data.title', { placeholder: '例：胸部CT 2026-11-20' }),
          input('内容', 'data.text', { multiline: true, maxLines: 6, required: true }),
        ] })
        children.push(actionBtn('收起', 'closematform'))
      }
      if (matForm === 'intake') {
        children.push(caption('模型按类别整理后会给一段 JSON（含 profile/orders/labs/records/materials）。原样粘进来提交，基本信息、医嘱、检验、病历、素材一起写进这位病人的档案。'))
        children.push({ type: 'form', submitLabel: '归档到本病人', submit: 'intakejson', children: [
          input('模型返回的 JSON', 'data.payload', { multiline: true, maxLines: 8, placeholder: '{\n  "profile": {"name":"张三","bed":"12"},\n  "orders": ["长期：..."],\n  "labs": [{"kind":"检验","items":"..."}]\n}' }),
        ] })
        children.push(actionBtn('收起', 'closematform'))
      }
      if (matForm === 'build') {
        const tpls0 = listTemplates()
        if (tpls0.length) {
          children.push({ type: 'form', submitLabel: '生成病历', submit: 'build', children: [
            input('模板', 'data.tpl', { options: tpls0.map(t => ({ label: t.label, value: t.id })), value: (tpls0[0] && tpls0[0].id) || '' }),
          ] })
        } else {
          children.push({ type: 'callout', tone: 'warn', text: '还没有病历模板。模板是所有对话共用的，先到「模板」按钮里新建一份。' })
        }
        children.push(actionBtn('收起', 'closematform'))
      }
      // 医嘱 / 检验 / 病程 的录入统一放到「本对话病人」，这里只汇总与跳转，避免两处重复表单
      children.push({ type: 'divider' })
      children.push(sectionLabel('医嘱 · 检验 · 病程'))
      children.push(caption(`医嘱在用 ${orders.filter(o => !o.stopped).length} 条（共 ${orders.length}）、检验 ${labs.length} 次、病程 ${recs.length} 条。录入和停止都在「本对话病人」里做，这里只汇总。`))
      children.push({ type: 'actions', items: [
        { label: '去本对话病人录入', action: 'gosession', icon: 'note', style: 'primary' },
      ] })
      return { v: 2, type: 'stack', title: `本对话素材库 · ${p.name}`, children }
    },
    data: (scope, emit) => {
      const sp = sessionPatient(scope)
      let n = 0
      try { n = listMaterials(sp.pid).length } catch {}
      let tplDefault2 = ''
      try { const l = listTemplates(); tplDefault2 = (l[0] && l[0].id) || '' } catch {}
      emit({ materials: n, day: today(), tpl: tplDefault2 })
      return () => {}
    },
    actions: {
      manualopen: () => ({ toast: '点「手工补录一条素材」展开表单' }),
      openmanual: () => { matForm = 'manual'; return { refresh: true } },
      openintake: () => { matForm = 'intake'; return { refresh: true } },
      openbuild: () => { matForm = 'build'; return { refresh: true } },
      closematform: () => { matForm = ''; return { refresh: true } },
      gosession: () => ({ open: 'panel:session-patient' }),
      savemanual: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const kindKey = { '检查单': 'report', '检验单': 'lab', '病历照片': 'record', '医嘱单': 'order', '口述/照片': 'photo' }[v.kind] || 'photo'
        const r = saveMaterialText(id, kindKey, v.title, v.text)
        return r.error ? { toast: r.error } : { toast: `已存素材：${v.title || '未命名'}`, refresh: true }
      },
      // 模型整理好的整段 JSON：一次归档（基本信息、医嘱、检验、病历、素材）
      intakejson: (scope, event) => {
        const sid = (scope && scope.sessionId) || ''
        const v = fieldVal(event)
        const raw = String(v.payload || v.json || v.text || '')
        if (!raw.trim()) return { toast: '先把模型返回的 JSON 粘进来' }
        const data = pickJsonBlock(raw) || (parseProfile(raw).data || null)
        if (!data) return { toast: '没认出 JSON，请把模型返回的整段结果原样粘进来' }
        const r = applyIntake(sid, data)
        return { toast: intakeSummary(r).slice(0, 80), refresh: true }
      },
      addorder: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const r = addOrder(id, v)
        return r.error ? { toast: r.error } : { toast: `已录入${v.kind || '长期'}医嘱`, refresh: true }
      },
      addlab: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const r = addLab(id, v)
        return r.error ? { toast: r.error } : { toast: `已保存${v.kind || '检验'}结果`, refresh: true }
      },
      addrecord: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const v = fieldVal(event)
        const r = appendRecord(id, v.date || v.day, v.text || v.content)
        return r.error ? { toast: r.error } : { toast: `已追加 ${r.day} 病程`, refresh: true }
      },
      build: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        const r = buildDoc(id, fieldVal(event).tpl, 6000)
        return r.error ? { toast: r.error } : { insert: r.text, toast: `已插入：${r.label}` }
      },
      // 点素材：先选中，再给删除按钮（删除要再点一次，防止误触）
      pickmaterial: (scope, event) => {
        const idx = argOf(event).idx
        selectedMaterial = Number.isInteger(Number(idx)) ? String(Number(idx)) : ''
        return { toast: '已选中，见下方详情与删除按钮', refresh: true }
      },
      delmaterial: (scope, event) => {
        const id = resolvePatient((scope && scope.sessionId) || '')
        if (!id) return { toast: '本对话还没有绑定病人' }
        if (selectedMaterial === '') return { toast: '先点一条素材' }
        const idx = Number(selectedMaterial)
        selectedMaterial = ''
        const r = deleteMaterial(id, idx)
        return r.error ? { toast: r.error } : { toast: '已删除这条素材', refresh: true }
      },
      golist: () => ({ open: 'panel:session-patient', toast: '病人库在「病案」里，点「展开病人库」即可' }),
      gome: () => ({ open: 'panel:session-patient' }),
    },
  })
}

let selectedMaterial = ''
let templateTpl = ''
let templateNew = false
// 续写段落的标记：第一段不加，之后每段前面加这个，删末段时按它切
const CUT_MARK = '\n〔续〕'
let appendOpen = false

// ---------- 设置：科室、医师签名、内置模板、解绑 ----------
// 这些都是「全局」的，跟某个病人无关，所以单独一页，四个原有面板不动。
let settingsSeedMsg = ''

function registerSettingsPanel(ctx) {
  registerGoPanel(ctx.dshGo, 'settings', {
    view: (scope) => {
      const cfg = loadConfig() || {}
      const sid = (scope && scope.sessionId) || ''
      const bound = boundPatient(sid)
      const bp = bound ? getPatient(bound) : null
      let patients = []
      let tpls = []
      try { patients = listPatients() } catch { patients = [] }
      try { tpls = listTemplates() } catch { tpls = [] }
      const children = [
        { type: 'callout', tone: 'info', text: `数据都在 ${ROOT}。下面的科室和医师签名是全局设置：新建病人默认用这个科室，生成病历默认用这个签名。` },
        { type: 'keyValue', items: [
          ['版本', VERSION],
          ['数据目录', ROOT],
          ['病人', patients.length + ' 位'],
          ['共用模板', tpls.length + ' 份'],
          ['本对话绑定', bp ? `${bp.name}（${bound}）` : '还没绑定'],
        ] },
        { type: 'divider' },
        { type: 'text', text: '基本设置', style: { weight: 'bold' } },
        { type: 'form', submitLabel: '保存设置', submit: 'savesettings', children: [
          input('默认科室', 'data.department', { value: String(cfg.department || ''), placeholder: '如 肾内科' }),
          input('医师签名', 'data.doctor', { value: String(cfg.doctor || ''), placeholder: '如 许志强' }),
        ] },
        { type: 'text', text: '医师签名留空时，生成病历里写「待补充」，不会编一个名字。', tone: 'muted', style: { size: 'caption' } },
      ]
      if (settingsSeedMsg) children.push({ type: 'callout', tone: 'good', text: settingsSeedMsg })
      children.push({ type: 'divider' })
      children.push(sectionLabel('内置提示词'))
      children.push(caption('开：每步给模型一段写作纪律（约 100 字，固定开销）；关：只靠工具说明，省 token 但容易漏节。'))
      children.push({ type: 'actions', items: [
        { label: cfg.agentPrompt === false ? '内置提示词：已关（点开）' : '内置提示词：已开（点关）', action: 'toggleprompt', icon: 'note' },
      ] })
      children.push({ type: 'divider' })
      children.push(sectionLabel('导出与体检'))
      if (lastExportTip) children.push({ type: 'callout', tone: 'info', text: lastExportTip })
      children.push(caption('导出的文件是纯 markdown，放在数据目录的「导出」子文件夹里，手机上可直接分享。'))
      children.push({ type: 'actions', items: [
        { label: bp ? `导出 ${bp.name} 的档案` : '导出本对话病人', action: 'exportone', icon: 'download' },
        { label: `导出全部（${patients.length} 位）`, action: 'exportall', icon: 'download' },
        { label: '数据体检', action: 'health', icon: 'shield' },
      ] })
      children.push({ type: 'divider' })
      const acts = [
        { label: '写入内置模板', action: 'seedtpl', icon: 'book' },
        { label: '共用模板库', action: 'gotpl', icon: 'book' },
        { label: '病人库', action: 'golist', icon: 'user' },
      ]
      if (bound) acts.push({ label: '解绑本对话', action: 'unbind' })
      children.push({ type: 'actions', items: acts })
      children.push({ type: 'text', text: '想换数据目录：启动引擎前设置环境变量 DSH_MED_ROOT，指到新文件夹，重启后生效。原来的数据不会自动搬过去。', tone: 'muted', style: { size: 'caption' } })
      return { v: 2, type: 'stack', title: '设置', children }
    },
    data: (scope, emit) => {
      const cfg = loadConfig() || {}
      emit({ department: String(cfg.department || ''), doctor: String(cfg.doctor || '') })
      return () => { }
    },
    actions: {
      savesettings: (scope, event) => {
        const cfg = loadConfig() || {}
        const v = fieldVal(event)
        const has = (k) => Object.prototype.hasOwnProperty.call(v, k)
        const dept = String(has('department') ? v.department : (cfg.department || '')).trim()
        const doc = String(has('doctor') ? v.doctor : (cfg.doctor || '')).trim()
        if (!dept) return { toast: '科室不能是空的', refresh: true }
        saveConfig({ department: dept, doctor: doc })
        return { patch: { department: dept, doctor: doc }, toast: `已保存：科室 ${dept}${doc ? '，签名 ' + doc : '，签名留空'}`, refresh: true }
      },
      toggleprompt: () => {
        const cfg = loadConfig() || {}
        const next = cfg.agentPrompt === false
        saveConfig({ agentPrompt: next })
        syncAgentPrompt()
        return { toast: next ? '已开启内置提示词，下一步生效' : '已关闭内置提示词，下一步生效', refresh: true }
      },
      seedtpl: () => {
        const added = seedTemplates()
        settingsSeedMsg = added.length ? `已写入内置模板：${added.join('、')}` : '内置模板都已经在了，没有重复写入。'
        return { toast: added.length ? `已写入 ${added.length} 份内置模板` : '已经都有了，没重复写', refresh: true }
      },
      gotpl: () => ({ open: 'panel:templates' }),
      golist: () => ({ open: 'panel:session-patient', toast: '病人库在「病案」里，点「展开病人库」即可' }),
      exportone: (scope) => {
        const sid = (scope && scope.sessionId) || ''
        const id = boundPatient(sid) || ''
        if (!id) return { toast: '本对话还没绑定病人，先绑定或用「导出全部」', refresh: true }
        const r = exportOnePatient(id)
        if (r.error) return { toast: r.error, refresh: true }
        lastExportTip = `已导出：${r.file}（${r.chars} 字）`
        return { toast: '已导出这份档案', refresh: true }
      },
      exportall: () => {
        const r = exportAllPatients()
        if (r.error) return { toast: r.error, refresh: true }
        lastExportTip = `已导出：${r.file}（${r.chars} 字）`
        return { toast: '已导出全部病人', refresh: true }
      },
      health: () => {
        lastExportTip = dataHealth()
        return { toast: '体检完成，结果在最上面', refresh: true }
      },
      unbind: (scope) => {
        const sid = (scope && scope.sessionId) || ''
        if (!sid) return { toast: '拿不到对话 id，无法解绑' }
        const bound = boundPatient(sid)
        if (!bound) return { toast: '本对话本来就没绑定', refresh: true }
        bindSession(sid, '')
        return { toast: '已解绑，本对话之后录数据要先绑定', refresh: true }
      },
    },
  })
}

// ==========================================================================
// DSH 工具面：同一套数据层，再给模型三个工具
// 只依赖 ctx.tools（Cordis 的通用工具注册表）。用低层 register 而不是
// defineTool，是为了让本插件不依赖 @deepseek-ai/dsh-tools 的解析路径：
// dsh 与 dsh-go 引擎都能直接加载这个文件夹。
// ==========================================================================

function oneLine(v) { return String(v == null ? '' : v).replace(/\n+/g, '；') }

function sessionIdOf(exec) {
  try {
    return String((exec && exec.agent && exec.agent.session && exec.agent.session.id) || (exec && exec.agent && exec.agent.id) || '')
  } catch { return '' }
}

// 工具写档案时：只覆盖传进来的非空字段，没传的保留原值
function mergePatient(id, form) {
  const p = getPatient(id)
  if (!p) return { error: '找不到这位病人' }
  const patch = { id }
  for (const k of PATIENT_FIELDS) {
    const v = form[k]
    if (v !== undefined && v !== null && String(v).trim()) patch[k] = String(v).trim()
  }
  return savePatient(patch)
}

function seedTemplates() {
  ensure()
  const added = []
  for (const t of DEFAULT_TEMPLATES) {
    const f = templateFile(t.id)
    if (existsSync(f)) {
      const cur = readJson(f, {})
      const legacy = LEGACY_TEMPLATES[t.id] || []
      if (legacy.includes(String(cur.content || '')) && cur.content !== t.content) {
        writeJson(f, { id: t.id, label: t.label, content: t.content, updated: Date.now() })
        added.push(t.label + '（已升级）')
      }
      continue
    }
    writeJson(f, { id: t.id, label: t.label, content: t.content, updated: Date.now() })
    added.push(t.label)
  }
  return added
}

function define(spec) {
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value == null ? '' : value) }],
    },
    ...(spec.readOnly ? { isConcurrencySafe: (args) => { try { return spec.readOnly(args || {}) === true } catch { return false } } } : {}),
    async execute(args, exec) {
      const a = args || {}
      if (exec && exec.signal && exec.signal.aborted) throw new Error('已取消')
      return spec.run(a, exec)
    },
  }
}

function bad(msg) { throw new Error(msg) }

function needPatient(a, exec) {
  const sid = sessionIdOf(exec)
  const pid = String((a && a.patientId) || (a && a.id) || boundPatient(sid) || '')
  if (!pid) bad('还没指定病人：先 med_patient action=bind 绑定一位，或在参数里传 patientId')
  const p = getPatient(pid)
  if (!p) bad('找不到病人 ' + pid + '，先用 med_patient action=list 看现有档案')
  return p
}

function recordCountOf(p) {
  return ((p && p.records) || '').match(/^## \d{4}-\d{2}-\d{2}/gm)?.length || 0
}

function patientLine(p, boundId) {
  const bits = [
    p.id,
    (p.name || '（无姓名）') + (p.sex ? ' ' + p.sex : '') + (p.age ? ' ' + p.age + '岁' : ''),
    p.dept || '',
    p.bed ? p.bed + '床' : '',
    p.diagnosis ? '诊断：' + clip(p.diagnosis, 40) : '诊断：待补充',
    (p.count || 0) + ' 条病程',
    p.id === boundId ? '【本对话已绑定】' : '',
  ]
  return '- ' + bits.filter(Boolean).join(' · ')
}

function patientSummary(p) {
  const bits = [
    p.sex || '性别待补充',
    p.age ? p.age + '岁' : '年龄待补充',
    p.dept || '',
    p.bed ? p.bed + '床' : '床号待补充',
    p.diagnosis ? '诊断 ' + clip(p.diagnosis, 30) : '诊断待补充',
  ]
  return bits.filter(Boolean).join('，')
}

const T_PATIENT = {
  action: {
    type: 'string',
    required: true,
    enum: ['list', 'get', 'save', 'bind', 'delete'],
    description: 'list 列全部病人；get 看一位的完整资料；save 新建或更新；bind 把当前对话绑定到某位病人；delete 移入回收站',
  },
  id: { type: 'string', description: '病人 id（列表第一列，形如 张三_肾内科）。get/bind/delete 用它；save 时传它表示更新这位' },
  name: { type: 'string', description: '姓名（save 新建时必填）' },
  sex: { type: 'string', description: '性别：男/女' },
  age: { type: 'string', description: '年龄，如 74' },
  dept: { type: 'string', description: '科室，默认取配置里的科室' },
  bed: { type: 'string', description: '床号' },
  mrno: { type: 'string', description: '住院号' },
  admit: { type: 'string', description: '入院日期，如 2026-11-20' },
  allergy: { type: 'string', description: '过敏史' },
  diagnosis: { type: 'string', description: '主诊断，多个用「；」分隔' },
  note: { type: 'string', description: '重要提示（风险、注意事项）' },
}

const T_CLINICAL = {
  action: {
    type: 'string',
    required: true,
    enum: ['add_order', 'stop_order', 'add_lab', 'add_record', 'edit_record', 'add_material', 'add_materials', 'list_materials', 'read_material', 'intake'],
    description: 'add_order 录医嘱；stop_order 停医嘱；add_lab 录检验/检查；add_record 追加病程；edit_record 更正某天病程（原文加删除线）；add_material 存一张照片/一段原文；add_materials 一次存多张照片的识别结果；list_materials 列素材；read_material 读全文；intake 把模型整理好的整段 JSON 一次归档',
  },
  patientId: { type: 'string', description: '病人 id；不传就用当前对话绑定的那位' },
  day: { type: 'string', description: '日期 YYYY-MM-DD，默认今天' },
  kind: { type: 'string', description: '医嘱类型（长期/临时）或检验检查类型（检验/检查）' },
  content: { type: 'string', description: '医嘱内容' },
  doctor: { type: 'string', description: '开嘱医师，默认取配置' },
  orderId: { type: 'string', description: 'stop_order 时要停的医嘱编号（o 开头）' },
  items: { type: 'string', description: 'add_lab 用：检验/检查结果原文，一条一次；批量素材请用 materials' },
  itemsText: { type: 'string', description: 'add_lab 的备用字段，和 items 同义，两者只传一个' },
  note: { type: 'string', description: '备注' },
  text: { type: 'string', description: '病程正文 / 素材正文' },
  title: { type: 'string', description: '素材标题，如 胸部CT 2026-11-20' },
  idx: { type: 'string', description: 'read_material 用：素材序号（list_materials 第一列，新的为 0）' },
  materials: {
    type: 'array',
    description: 'add_materials 批量用：每条 { materialKind, title, text }；多张照片一次传，最多 10 条',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        materialKind: { type: 'string', description: '病历/检验/检查/医嘱' },
        title: { type: 'string', description: '带日期的标题，如 胸部CT 2026-11-20' },
        text: { type: 'string', description: '照片里识别出的原文' },
      },
    },
  },
  materialKind: { type: 'string', description: '素材类别：检查单/检验单/病历照片/医嘱单/口述' },
  payload: { type: 'string', description: 'intake 用：模型整理好的 JSON 原文' },
}

const T_DOC = {
  action: {
    type: 'string',
    required: true,
    enum: ['list_templates', 'read_template', 'save_template', 'delete_template', 'build', 'set_config', 'seed_templates'],
    description: 'list_templates 列模板；read_template 读全文；save_template 新建或改；delete_template 删；build 生成病历写作指令；set_config 改科室/医师签名；seed_templates 写入内置模板。病历正文的读写与质控只在面板里做，不进对话上下文',
  },
  templateId: { type: 'string', description: '模板 id（list_templates 第一列）' },
  template: { type: 'string', description: '模板名称关键词，如 首次病程 / 主治查房；不传 templateId 时用它匹配' },
  label: { type: 'string', description: '模板名称' },
  content: { type: 'string', description: '模板正文，可用 {姓名} {主诊断} 等占位符' },
  patientId: { type: 'string', description: 'build 时的病人 id；不传就用当前对话绑定的' },
  department: { type: 'string', description: 'set_config：科室，如 肾内科' },
  doctor: { type: 'string', description: 'set_config：医师签名' },
}

function runPatientTool(a, exec) {
  const sid = sessionIdOf(exec)
  const bound = boundPatient(sid)
  switch (a.action) {
    case 'list': {
      const list = listPatients()
      const lines = [
        '数据目录：' + ROOT,
        '共 ' + list.length + ' 位病人' + (bound ? '；本对话绑定的是 ' + bound : '；本对话还没绑定病人'),
      ]
      if (!list.length) lines.push('（还没有病人。用 action=save 新建，或 action=bind 已有）')
      for (const p of list) lines.push(patientLine(p, bound))
      return lines.join('\n')
    }
    case 'get': {
      const id = String(a.id || bound || '')
      if (!id) bad('没有指定病人，也没有绑定；先 action=list 看档案，再 action=get id=…')
      const p = getPatient(id)
      if (!p) bad('找不到病人 ' + id)
      const orders = loadOrders(id)
      const labs = labRecords(id)
      const mats = readMaterials(id)
      const lines = [
        '# ' + p.name + '（' + p.id + '）' + (p.id === bound ? '【本对话已绑定】' : ''),
        '科室：' + (p.dept || '未填') + '；性别：' + (p.sex || '待补充') + '；年龄：' + (p.age || '待补充') + '；床号：' + (p.bed || '待补充'),
        '住院号：' + (p.mrno || '待补充') + '；入院日期：' + (p.admit || '待补充') + '；过敏史：' + (p.allergy || '待补充'),
        '主诊断：' + (p.diagnosis || '待补充'),
        p.note ? '重要提示：' + p.note : '',
        '病程 ' + recordCountOf(p) + ' 条；医嘱 ' + orders.length + ' 条（在用 ' + orders.filter(o => !o.stopped).length + '）；检验检查 ' + labs.length + ' 次；素材 ' + mats.length + ' 条',
      ].filter(Boolean)
      if (orders.length) {
        lines.push('', '最近医嘱：')
        for (const o of orders.slice(0, 8)) lines.push('- ' + o.id + ' ' + o.day + ' ' + o.kind + (o.stopped ? '（已停）' : '') + '：' + clip(oneLine(o.content), 60))
      }
      if (labs.length) {
        lines.push('', '最近检验检查：')
        for (const l of labs.slice(0, 5)) lines.push('- ' + l.day + ' ' + l.kind + '：' + clip(oneLine(l.items), 80))
      }
      const rec = latestRecords(p.records || '', 2, 1200)
      if (rec) lines.push('', '最近病程：', rec)
      return lines.join('\n')
    }
    case 'save': {
      const existId = String(a.id || '') || findByName(a.name)
      const r = existId ? mergePatient(existId, a) : savePatient(a)
      if (r.error) bad(r.error)
      const p = getPatient(r.id) || {}
      const extra = []
      if (sid) {
        const b = boundPatient(sid)
        if (!b) { bindSession(sid, r.id); extra.push('已顺手绑定到本对话') }
        else if (b === r.id) extra.push('本对话绑定的就是他')
        const t = boundPatient(sid) === r.id ? syncTitle(liveCtx, sid, r.id) : { ok: false }
        if (t.ok) extra.push('标题已改为 ' + t.title)
      }
      return '已保存 ' + p.name + '（' + p.id + '）：' + patientSummary(p) + (extra.length ? '；' + extra.join('；') : '')
    }
    case 'bind': {
      let id = String(a.id || '')
      if (!id && a.name) {
        const hit = listPatients().find(x => x.name === String(a.name).trim()) || listPatients().find(x => String(x.name || '').includes(String(a.name).trim()))
        if (hit) id = hit.id
      }
      if (!id) bad('bind 要传 id（列表第一列）或 name（病人姓名）')
      if (!getPatient(id)) bad('找不到病人 ' + id)
      if (!sid) bad('这次调用拿不到对话 id，无法绑定；可以在参数里直接传 patientId')
      bindSession(sid, id)
      const p = getPatient(id)
      const t = syncTitle(liveCtx, sid, id)
      return '本对话已绑定 ' + p.name + '（' + id + '）' + (t.ok ? '，标题改为 ' + t.title : '') + '。之后录数据不传 patientId 就用他。'
    }
    case 'delete': {
      const id = String(a.id || '')
      if (!id) bad('delete 要传 id')
      const r = deletePatient(id)
      if (r.error) bad(r.error)
      return '已把 ' + id + ' 移入回收站（数据没删，可从 ' + join(ROOT, '回收站') + ' 找回）'
    }
    default:
      bad('未知 action：' + a.action)
  }
}

function runClinicalTool(a, exec) {
  // intake 例外：payload 里带 profile 时，它自己就能建档并绑定，
  // 新对话第一次拍照/粘病历不该先被「还没指定病人」拦下来
  const p = a.action === 'intake' ? null : needPatient(a, exec)
  switch (a.action) {
    case 'add_order': {
      const r = addOrder(p.id, a)
      if (r.error) bad(r.error)
      const live = loadOrders(p.id).filter(o => !o.stopped).length
      return '已录 ' + r.item.kind + '医嘱（' + r.item.day + '）：' + oneLine(r.item.content) + '。编号 ' + r.item.id + '，当前在用 ' + live + ' 条。'
    }
    case 'stop_order': {
      if (!a.orderId) bad('stop_order 要传 orderId，可先用 med_patient action=get 看编号')
      const r = stopOrder(p.id, a.orderId)
      if (r.error) bad(r.error)
      return '已停医嘱：' + oneLine(r.item.content) + '（' + fmt(Date.now()) + '）'
    }
    case 'add_lab': {
      const r = addLab(p.id, a)
      if (r.error) bad(r.error)
      return '已存 ' + r.rec.kind + '（' + r.rec.day + '）：' + clip(oneLine(r.rec.items), 100) + '。共 ' + labRecords(p.id).length + ' 次记录。'
    }
    case 'add_record': {
      const r = appendRecord(p.id, a.day, a.text || a.content)
      if (r.error) bad(r.error)
      return '已追加 ' + r.day + ' 的病程到 ' + p.name + '，现在是第 ' + recordCountOf(getPatient(p.id)) + ' 条（原文未覆盖）。'
    }
    case 'edit_record': {
      const r = editRecord(p.id, a.day, a.text || a.content)
      if (r.error) bad(r.error)
      return '已更正 ' + a.day + ' 的记录：原文加删除线保留，新内容追加在后。'
    }
    case 'add_materials': {
      // 新参数叫 materials；旧调用传 items 数组也继续认，避免升级后老提示词失效
      const arr = Array.isArray(a.materials) ? a.materials : (Array.isArray(a.items) ? a.items : [])
      if (!arr.length) bad('add_materials 要传 materials（每张照片一条 { materialKind, title, text }）')
      let ok = 0, dup = 0
      const names = []
      const errs = []
      for (const it of arr.slice(0, 10)) {
        if (!it || !String(it.text || it.content || '').trim()) continue
        const kind = normKind(it.materialKind || it.kind, it.title, it.text || it.content)
        const r = saveMaterialText(p.id, kind, it.title, it.text || it.content)
        if (r.error) { errs.push(r.error); continue }
        try { syncRecordFromMaterial(p, kind, it.text || it.content) } catch {}
        if (r.dup) { dup++; continue }
        ok++
        if (names.length < 3) names.push(String(r.head || '').split(' · ').slice(-1)[0])
      }
      if (!ok && !dup) bad(errs[0] || '没有可存的素材')
      return `已存 ${ok} 条素材${names.length ? `（${names.join('、')}${ok > names.length ? '等' : ''}）` : ''}${dup ? `，跳过 ${dup} 条重复` : ''}${errs.length ? `，${errs.length} 条失败` : ''}。`
    }
    case 'list_materials': {
      const mats = listMaterials(p.id)
      if (!mats.length) return '这位病人还没有素材。用 action=add_material 存一条。'
      const rows = mats.slice().reverse().map((m, i) => `${i} ${m.time} · ${m.kindLabel} · ${m.title}（${String(m.body || '').length}字）`)
      return `素材 ${mats.length} 条（新的在前）：\n${rows.join('\n')}\n用 action=read_material idx=序号 读全文；build 会自动带最新一条的长摘录。`
    }
    case 'read_material': {
      const mats = listMaterials(p.id).slice().reverse()
      let m = null
      const idx = a.idx === undefined || a.idx === null ? '' : String(a.idx).trim()
      if (idx !== '' && /^\d+$/.test(idx)) m = mats[Number(idx)] || null
      if (!m && a.title) m = mats.find(x => String(x.title || '').includes(String(a.title).trim())) || null
      if (!m) bad('没找到这条素材；先 action=list_materials 看序号')
      const body = String(m.body || '')
      return `## ${m.time} ${m.kindLabel} ${m.title}\n${body.length > 6000 ? body.slice(0, 6000) + '\n…（已截断，原文在素材文件里）' : body}`
    }
    case 'add_material': {
      const kind = normKind(a.materialKind || a.kind, a.title, a.text || a.content)
      const r = saveMaterialText(p.id, kind, a.title, a.text || a.content)
      if (r.error) bad(r.error)
      try { syncRecordFromMaterial(p, kind, a.text || a.content) } catch {}
      if (r.dup) return '已存素材：' + r.head + '（与已有素材“' + (r.dupOf || '') + '”内容相同，已跳过，不重复占档案）'
      return '已存素材：' + r.head + '（共 ' + readMaterials(p.id).length + ' 条，图片本身不保存）'
    }
    case 'intake': {
      const raw = String(a.payload || '')
      if (!raw.trim()) bad('intake 要传 payload（模型整理好的 JSON）')
      let data = pickJsonBlock(raw)
      if (!data) { try { data = JSON.parse(raw) } catch { data = null } }
      if (!data) data = sniffProfile(raw)
      if (!data) bad('这段内容里没认出 JSON，也没认出姓名床号；请让模型按 {profile, orders, labs, records, materials} 输出')
      const r = applyIntake(sessionIdOf(exec), data, { patientId: a.patientId || (p ? p.id : '') })
      return intakeSummary(r)
    }
    default:
      bad('未知 action：' + a.action)
  }
}

function runDocumentTool(a, exec) {
  switch (a.action) {
    case 'list_templates': {
      const list = listTemplates()
      if (!list.length) return '模板目录还是空的（' + DIRS.templates + '）。可以用 action=seed_templates 写入内置模板，或 action=save_template 新建。'
      return [
        '共用模板 ' + list.length + ' 份（所有对话、所有病人共用；存在 ' + DIRS.templates + '）',
        ...list.map(t => '- ' + t.id + ' · ' + t.label + ' · ' + t.content.length + ' 字'),
      ].join('\n')
    }
    case 'read_template': {
      const t = getTemplate(String(a.templateId || ''))
      if (!t) bad('找不到该模板，先用 action=list_templates 看 id')
      return '# ' + t.label + '（' + t.id + '）\n\n' + t.content
    }
    case 'save_template': {
      const r = saveTemplate({ id: a.templateId, label: a.label, content: a.content })
      if (r.error) bad(r.error)
      const t = getTemplate(r.id)
      return '已保存模板「' + t.label + '」（' + r.id + '），' + t.content.length + ' 字。生成时用 med_document action=build templateId=' + r.id + '。'
    }
    case 'delete_template': {
      const r = deleteTemplate(String(a.templateId || ''))
      if (r.error) bad(r.error)
      return '已删除该模板（原文件加 _已删除_ 前缀保留，可手工找回）'
    }
    case 'seed_templates': {
      const added = seedTemplates()
      return added.length ? '已写入内置模板：' + added.join('、') : '内置模板（共 ' + DEFAULT_TEMPLATES.length + ' 份）都已经在了，没有重复写入'
    }
    case 'set_config': {
      const next = saveConfig({ department: a.department, doctor: a.doctor })
      return '配置已保存：科室 ' + next.department + '；医师签名 ' + (next.doctor || '（空，生成时写「待补充」）')
    }
    case 'build': {
      const sid = sessionIdOf(exec)
      const pid = String(a.patientId || boundPatient(sid) || '')
      if (!pid) bad('还没绑定病人：先 med_patient action=bind，或传 patientId')
      let tplId = String(a.templateId || '').trim()
      const list = listTemplates()
      if (!list.length) bad('模板库是空的，先用 action=seed_templates 或 action=save_template')
      if (!tplId) {
        const kw = String(a.template || '').trim()
        if (!kw) bad('请指定模板：传 template 关键词（如「首次病程」「主治查房」），或传 templateId。现有模板：' + list.map(t => t.label).join('、'))
        const hit = list.find(t => String(t.label).includes(kw)) || list.find(t => String(t.id).includes(kw))
        if (!hit) bad('没有名称含「' + kw + '」的模板。现有模板：' + list.map(t => t.label).join('、'))
        tplId = hit.id
      }
      if (!getPatient(pid)) bad('找不到病人 ' + pid + '，先用 med_patient action=list 看档案')
      const r = buildDoc(pid, tplId, 6000)
      if (r.error) bad(r.error)
      return r.text + '\n（以上是写作指令和资料，按【模板】的结构写出病历正文（分节或一段，以模板为准）；本次没提及的沿用既往记录，从未记录过才写「待补充」，不要编造。只输出正文，不要解释过程，也不要再次调用工具。）'
    }
    default:
      bad('未知 action：' + a.action)
  }
}

export const dshTools = {
  patient: define({
    name: 'med_patient',
    description: '病历工作台的病人档案。action=list 列全部病人；get 看一位的完整资料（含最近医嘱、检验、病程）；save 新建或更新病人信息；bind 把当前对话绑定到某位病人（之后录数据不传 patientId 就用他）；delete 移入回收站。数据存在本机「病历」目录，不进对话上下文。',
    parameters: T_PATIENT,
    readOnly: (a) => a.action === 'list' || a.action === 'get',
    run: runPatientTool,
  }),
  clinical: define({
    name: 'med_clinical',
    description: '病历工作台的临床记录：录医嘱、停医嘱、录检验检查、追加病程、更正病程（原文加删除线）、存文字素材（单条或批量照片）、列素材、读素材全文，或把整段 JSON 一次归档。写之前先用 med_patient 确认绑定的病人。医嘱/检验/病程只追加不覆盖。',
    parameters: T_CLINICAL,
    readOnly: () => false,
    run: runClinicalTool,
  }),
  document: define({
    name: 'med_document',
    description: '病历工作台的模板与病历生成。列模板、读模板、存模板、删模板、写入内置模板、改科室与医师签名，或用 action=build 按共用模板生成一段「病历写作指令 + 该病人全部资料」，再由你按模板小节写出病历正文。',
    parameters: T_DOC,
    readOnly: (a) => a.action === 'list_templates' || a.action === 'read_template' || a.action === 'build',
    run: runDocumentTool,
  }),
}

function registerTools(ctx) {
  ctx.tools.register(dshTools.patient)
  ctx.tools.register(dshTools.clinical)
  ctx.tools.register(dshTools.document)
}


