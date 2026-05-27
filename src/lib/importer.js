// <DATA_IMPORTER_START>
        // --- 2. 导入引擎 (Importer) ---
import { DB } from "./db";
        export const Importer = {
            findList(data) {
                // 1. 如果本身就是数组，直接返回
                if (Array.isArray(data)) return data;
                
                if (typeof data === 'object' && data !== null) {
                    // 2. 优先检查常规包裹字段（医考帮等普通结构在这里就命中了）
                    if (Array.isArray(data.data)) return data.data;
                    if (Array.isArray(data.list)) return data.list;
                    
                    // 3. 浅层遍历寻找数组
                    for (let key in data) {
                        if (Array.isArray(data[key]) && data[key].length > 0) return data[key];
                    }
                    
                    // 4. 🚀 核心修复：递归深层查找（专门对付极光这种 data: { questions: [...] } 的深层嵌套）
                    for (let key in data) {
                        if (typeof data[key] === 'object' && data[key] !== null) {
                            const nestedList = this.findList(data[key]);
                            if (nestedList.length > 0) return nestedList;
                        }
                    }
                }
                return [];
            },

            extractAnswerKeys(ans) {
                if (Array.isArray(ans)) {
                    const merged = ans
                        .map((item) => this.extractAnswerKeys(item))
                        .flat();
                    return [...new Set(merged)].sort();
                }

                if (ans === null || ans === undefined) return [];

                const raw = String(ans).trim().toUpperCase();
                if (!raw) return [];

                if (/^[A-Z]+$/.test(raw)) {
                    return [...new Set(raw.split(''))].sort();
                }

                const matches = raw.match(/[A-Z]/g) || [];
                return [...new Set(matches)].sort();
            },

            normalizeAnswer(ans) {
                const keys = this.extractAnswerKeys(ans);
                return keys.join(',');
            },

            getQuestionTypeMeta(ans) {
                const keys = this.extractAnswerKeys(ans);
                return {
                    answer: keys.join(','),
                    is_Multiple: keys.length >= 2,
                };
            },

            normalizeOptions(opts) {
                const map = {};
                const keys = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
                if (Array.isArray(opts)) {
                    opts.forEach((o, i) => {
                        if (typeof o === 'string') map[keys[i]] = o;
                        else if (o.key && o.title) map[o.key] = o.title;
                    });
                } else if (opts && typeof opts === 'object') {
                    Object.entries(opts).forEach(([key, value]) => {
                        const normalizedKey = String(key || "").trim().toUpperCase();
                        const normalizedValue = String(value || "").trim();
                        if (normalizedKey && normalizedValue) map[normalizedKey] = normalizedValue;
                    });
                }
                return map;
            },
            async executeFoJiao(jsonData, ruleText) {
                const lines = ruleText.trim().split('\n').map(l => l.trim()).filter(l => l);
                if (lines.length === 0) throw new Error("规则为空");

                const subjectTitle = lines[0];
                const splitPoints = [];

                for (let i = 1; i < lines.length; i++) {
                    const match = lines[i].match(/^(\d+)\s+(.*)$/);
                    if (match) {
                        splitPoints.push({
                            start: parseInt(match[1]) - 1,
                            title: match[2]
                        });
                    }
                }

                splitPoints.sort((a, b) => a.start - b.start);

                const rawList = this.findList(jsonData);
                if (!rawList.length) throw new Error("JSON 中未找到题目列表");

                const subjectId = 'sub_' + Date.now();
                const subject = {
                    id: subjectId,
                    title: subjectTitle,
                    chapters: [],
                    totalQuestions: 0
                };

                const allQs = [];
                const totalQ = rawList.length;

                splitPoints.forEach((point, idx) => {
                    const start = point.start;
                    const nextPoint = splitPoints[idx + 1];
                    const end = nextPoint ? nextPoint.start : totalQ;

                    if (start >= totalQ) return;

                    const chapterId = `chap_${subjectId}_${idx}`;
                    const chunk = rawList.slice(start, end);

                    subject.chapters.push({
                        id: chapterId,
                        title: point.title,
                        count: chunk.length
                    });

                    chunk.forEach((rawQ, qIdx) => {
                        const answerMeta = this.getQuestionTypeMeta(rawQ.a || rawQ.answer);
                        allQs.push({
                            id: `q_${chapterId}_${qIdx}`,
                            chapterId: chapterId,
                            text: rawQ.s || rawQ.title || "无题干",
                            options: this.normalizeOptions(rawQ.o || rawQ.option),
                            answer: answerMeta.answer,
                            is_Multiple: answerMeta.is_Multiple,
                            explanation: rawQ.m || rawQ.explain || "暂无解析"
                        });
                    });
                });

                subject.totalQuestions = allQs.length;
                await DB.saveData(subject, allQs);

                return {
                    success: true,
                    count: subject.totalQuestions,
                    subjectName: subject.title
                };
            },

            async executeYiKaoBang(catalogJson, questionsJsonList, meta = {}) {
                const rawCatalog = this.findList(catalogJson);
                if (!rawCatalog.length) throw new Error("目录文件解析为空");

                const source = meta.source || "医考帮";
                const sourceKey = meta.sourceKey || "yikaobang";
                const sourceLabel = meta.sourceLabel || "医考帮";

                const subjectsMap = {};
                const chapterToSubMap = {};

                const commonMeta = {
                    source,
                    sourceKey,
                    sourceLabel,
                    subscribeId: meta.subscribeId || "",
                    bankName: meta.bankName || "",
                    bankDir: meta.bankDir || "",
                    bankMode: meta.bankMode || sourceKey,
                    isDownloaded: meta.isDownloaded === false ? false : true,
                };

                rawCatalog.forEach(item => {
                    if (String(item.parent_id) === "0") {
                        const subId = String(item.chapter_id);

                        const subject = {
                            id: subId,
                            title: item.title || "未知科目",
                            ...commonMeta,
                            chapters: [],
                            totalQuestions: 0
                        };

                        subjectsMap[subId] = subject;

                        if (item.children && Array.isArray(item.children)) {
                            item.children.forEach(child => {
                                const chapId = String(child.chapter_id);
                                subject.chapters.push({
                                    id: chapId,
                                    title: child.title || "未知章节",
                                    count: 0
                                });
                                chapterToSubMap[chapId] = subId;
                            });
                        }
                    }
                });

                let allRawQuestions = [];
                questionsJsonList.forEach(json => {
                    const list = this.findList(json);
                    allRawQuestions = allRawQuestions.concat(list);
                });

                if (allRawQuestions.length === 0) {
                    throw new Error("所有题库文件中均未找到题目数据");
                }

                const questionsToSave = [];
                let matchedCount = 0;

                allRawQuestions.forEach(q => {
                    const chapId = String(q.chapter_id);
                    const subId = chapterToSubMap[chapId];

                    if (subId && subjectsMap[subId]) {
                        const answerMeta = this.getQuestionTypeMeta(q.answer || q.a);
                        const standardQ = {
                            id: String(q.id),
                            chapterId: chapId,
                            text: q.title || q.s || "无题干",
                            options: this.normalizeOptions(q.option || q.o),
                            answer: answerMeta.answer,
                            is_Multiple: answerMeta.is_Multiple,
                            explanation: q.explain || q.analysis || q.analysisText || q.m || "暂无解析",
                            sourceFile: q.__sourceFile || "",
                            bankDir: meta.bankDir || "",
                        };

                        questionsToSave.push(standardQ);
                        subjectsMap[subId].totalQuestions++;

                        const chap = subjectsMap[subId].chapters.find(c => c.id === chapId);
                        if (chap) chap.count++;
                        matchedCount++;
                    }
                });

                if (matchedCount === 0) {
                    throw new Error("导入失败：题目文件与目录不匹配");
                }

                for (const subId in subjectsMap) {
                    const sub = subjectsMap[subId];
                    if (sub.totalQuestions > 0) {
                        const subQs = questionsToSave.filter(q => chapterToSubMap[q.chapterId] === sub.id);
                        await DB.saveData(sub, subQs);
                    }
                }

                return {
                    success: true,
                    count: matchedCount,
                    subjectName: `批量(${Object.keys(subjectsMap).length}科)`
                };
            },

            async executezhuoyue(catalogJson, questionsJsonList, meta = {}) {
                const catalogList = Array.isArray(catalogJson)
                    ? catalogJson.filter(Boolean)
                    : [catalogJson].filter(Boolean);

                // 1. 先从“科目目录内”的副目录.json里找真正可用的卓越目录
                //    特征：data.subcourse + data.chapters
                const subjectCatalog =
                    questionsJsonList.find(
                        (json) => json?.data?.subcourse && Array.isArray(json?.data?.chapters)
                    ) ||
                    catalogList.find(
                        (json) => json?.data?.subcourse && Array.isArray(json?.data?.chapters)
                    );

                if (!subjectCatalog?.data?.subcourse || !Array.isArray(subjectCatalog?.data?.chapters)) {
                    throw new Error("卓越导入失败：未找到科目副目录.json（需包含 data.subcourse 和 data.chapters）");
                }

                const subInfo = subjectCatalog.data.subcourse;
                const rawChapters = subjectCatalog.data.chapters;

                // 2. 主目录现在只是科目参数列表，可用于补充/校验科目名
                const mainSubjectList = catalogList.flatMap((json) =>
                    Array.isArray(json?.data) ? json.data : []
                );

                const mainMatchedSubject =
                    mainSubjectList.find((item) => String(item?.id) === String(subInfo?.id)) ||
                    mainSubjectList.find((item) => String(item?.name || "").trim() === String(subInfo?.name || "").trim());

                const source = meta.source || "卓越";
                const sourceKey = meta.sourceKey || "zhuoyue";
                const sourceLabel = meta.sourceLabel || "卓越";

                const commonMeta = {
                    source,
                    sourceKey,
                    sourceLabel,
                    subscribeId: meta.subscribeId || "",
                    bankName: meta.bankName || "",
                    bankDir: meta.bankDir || "",
                    bankMode: meta.bankMode || sourceKey,
                    isDownloaded: meta.isDownloaded === false ? false : true,
                };

                const subject = {
                    id: String(subInfo.id),
                    title: subInfo.name || mainMatchedSubject?.name || "卓越科目",
                    ...commonMeta,
                    chapters: [],
                    totalQuestions: 0
                };

                // 3. 建立章节表、合法章节集合、题目ID -> 章节ID 映射
                const validChapIds = new Set();
                const qIdToChapId = {};

                rawChapters.forEach((chap) => {
                    const chapId = String(chap.id);
                    validChapIds.add(chapId);

                    subject.chapters.push({
                        id: chapId,
                        title: chap.name || "未知章节",
                        count: 0
                    });

                    if (Array.isArray(chap.questionIdTypes)) {
                        chap.questionIdTypes.forEach((pair) => {
                            if (Array.isArray(pair) && pair.length > 0) {
                                qIdToChapId[String(pair[0])] = chapId;
                            }
                        });
                    }
                });

                // 4. 收集题目数据：
                //    - 跳过副目录.json
                //    - 兼容题目文件是根数组 或 { data: [] } 两种写法
                let allRawQs = [];

                questionsJsonList.forEach((json) => {
                    if (json === subjectCatalog) return;

                    if (Array.isArray(json)) {
                        allRawQs = allRawQs.concat(json);
                        return;
                    }

                    if (Array.isArray(json?.data)) {
                        allRawQs = allRawQs.concat(json.data);
                    }
                });

                if (allRawQs.length === 0) {
                    throw new Error("卓越导入失败：未找到题目数据");
                }

                const questionsToSave = [];
                let matchedCount = 0;

                allRawQs.forEach((q) => {
                    const qId = String(q?.id || "");

                    // 新示例题目里本身就有 chapterId，优先直接用；
                    // 如果没有，再回退到 questionIdTypes 的映射
                    const chapId = String(
                        q?.chapterId ||
                        q?.chapter_id ||
                        qIdToChapId[qId] ||
                        ""
                    );

                    if (!chapId || !validChapIds.has(chapId)) return;

                    const opts = {};
                    ["a", "b", "c", "d", "e", "f", "g"].forEach((k) => {
                        const val = q?.[k];
                        if (val !== undefined && val !== null && String(val).trim() !== "") {
                            opts[k.toUpperCase()] = val;
                        }
                    });

                    const answerMeta = this.getQuestionTypeMeta(q?.obAnswer || q?.answer || q?.correct_answer || "");
                    const standardQ = {
                        id: qId,
                        chapterId: chapId,
                        text: q?.questionTitle || q?.title || q?.s || "无题干",
                        options: opts,
                        answer: answerMeta.answer,
                        is_Multiple: answerMeta.is_Multiple,
                        explanation: q?.analyzeWord || q?.explain || q?.analysis || q?.analysisText || q?.m || q?.explanation || "暂无解析",
                        sourceFile: q?.__sourceFile || "",
                        bankDir: meta.bankDir || "",
                    };

                    questionsToSave.push(standardQ);
                    subject.totalQuestions++;

                    const chapObj = subject.chapters.find((c) => c.id === chapId);
                    if (chapObj) chapObj.count++;

                    matchedCount++;
                });

                if (matchedCount === 0) {
                    throw new Error("卓越导入失败：题目与副目录章节完全不匹配");
                }

                await DB.saveData(subject, questionsToSave);

                return {
                    success: true,
                    count: matchedCount,
                    subjectName: subject.title
                };
            },

            async executeJiGuang(catalogJsonList, questionsJsonList, meta = {}) {
                const catalogs = Array.isArray(catalogJsonList) ? catalogJsonList : [catalogJsonList];

                const source = meta.source || "极光";
                const sourceKey = meta.sourceKey || "jiguang";
                const sourceLabel = meta.sourceLabel || "极光";

                const commonMeta = {
                    source,
                    sourceKey,
                    sourceLabel,
                    subscribeId: meta.subscribeId || "",
                    bankName: meta.bankName || "",
                    bankDir: meta.bankDir || "",
                    bankMode: meta.bankMode || sourceKey,
                    isDownloaded: meta.isDownloaded === false ? false : true,
                };

                let allRawQs = [];
                questionsJsonList.forEach(json => {
                    const list = this.findList(json);
                    allRawQs = allRawQs.concat(list);
                });

                if (allRawQs.length === 0) throw new Error("未找到题目数据");

                let probeChapterId = null;
                for (let item of allRawQs) {
                    const q = item.data ? item.data : item;
                    if (q && q.chapter_id) {
                        probeChapterId = String(q.chapter_id);
                        break;
                    }
                }

                let targetCatalogData = null;
                for (let cat of catalogs) {
                    if (cat?.data?.chapters) {
                        const match = cat.data.chapters.find(c => String(c.id) === probeChapterId);
                        if (match) {
                            targetCatalogData = cat.data;
                            break;
                        }
                    }
                }

                if (!targetCatalogData) {
                    throw new Error("题目归属的章节ID与所有目录均不匹配");
                }

                const subject = {
                    id: String(targetCatalogData.id || "sub_jiguang_" + Date.now()),
                    title: targetCatalogData.name || "极光科目",
                    ...commonMeta,
                    chapters: [],
                    totalQuestions: 0
                };

                const validChapIds = new Set();
                targetCatalogData.chapters.forEach(chap => {
                    const chapId = String(chap.id);
                    subject.chapters.push({
                        id: chapId,
                        title: chap.name || "未知章节",
                        count: 0
                    });
                    validChapIds.add(chapId);
                });

                const questionsToSave = [];
                let matchedCount = 0;

                allRawQs.forEach(item => {
                    const q = item.data ? item.data : item;
                    if (!q.id || !q.chapter_id) return;

                    const chapId = String(q.chapter_id);
                    if (validChapIds.has(chapId)) {
                        let rawExplain = q.ai_explanation || q.explain || q.analysis || q.analysisText || q.explanation || "暂无解析";
                        let htmlExplain = rawExplain
                            .replace(/\n/g, "<br/>")
                            .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>");

                        const answerMeta = this.getQuestionTypeMeta(q.correct_answer || "");
                        const standardQ = {
                            id: String(q.id),
                            chapterId: chapId,
                            text: q.content || "无题干",
                            options: q.options || {},
                            answer: answerMeta.answer,
                            is_Multiple: answerMeta.is_Multiple,
                            explanation: htmlExplain,
                            sourceFile: q.__sourceFile || item.__sourceFile || "",
                            bankDir: meta.bankDir || "",
                        };

                        questionsToSave.push(standardQ);
                        subject.totalQuestions++;

                        const chapObj = subject.chapters.find(c => c.id === chapId);
                        if (chapObj) chapObj.count++;

                        matchedCount++;
                    }
                });

                if (matchedCount === 0) {
                    throw new Error("导入失败：题目归属的章节ID与目录完全不匹配");
                }

                await DB.saveData(subject, questionsToSave);

                return {
                    success: true,
                    count: matchedCount,
                    subjectName: subject.title
                };
            },

            async execute522(catalogJsonList, questionsJsonList, meta = {}) {
                const catalogs = Array.isArray(catalogJsonList) ? catalogJsonList : [catalogJsonList].filter(Boolean);
                const allJson = [...catalogs, ...(questionsJsonList || [])].filter(Boolean);

                const source = meta.source || "522";
                const sourceKey = meta.sourceKey || "522";
                const sourceLabel = meta.sourceLabel || "522";

                const commonMeta = {
                    source,
                    sourceKey,
                    sourceLabel,
                    subscribeId: meta.subscribeId || "",
                    bankName: meta.bankName || "",
                    bankDir: meta.bankDir || "",
                    bankMode: meta.bankMode || sourceKey,
                    isDownloaded: meta.isDownloaded === false ? false : true,
                };

                const catalog = allJson.find((json) => {
                    const list = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
                    return list.some((item) => String(item?.parent_id) === "0" && Array.isArray(item?.children));
                });

                if (!catalog) throw new Error(`${sourceLabel}导入失败：未找到目录JSON`);

                const catalogList = Array.isArray(catalog)
                    ? catalog
                    : (Array.isArray(catalog?.data) ? catalog.data : []);
                const root = catalogList.find((item) => String(item?.parent_id) === "0" && Array.isArray(item?.children));
                if (!root) throw new Error(`${sourceLabel}导入失败：目录JSON缺少根章节`);

                const subject = {
                    id: String(root.chapter_id || `sub_${Date.now()}`),
                    title: root.title || meta.bankName || "522题库",
                    ...commonMeta,
                    chapters: [],
                    totalQuestions: 0,
                };

                const chapterTitleToId = {};
                const validChapIds = new Set();
                (root.children || []).forEach((child) => {
                    const chapId = String(child.chapter_id || "");
                    if (!chapId) return;
                    validChapIds.add(chapId);
                    chapterTitleToId[String(child.title || "").trim()] = chapId;
                    subject.chapters.push({
                        id: chapId,
                        title: child.title || "未知章节",
                        count: 0,
                    });
                });

                let rawItems = [];
                allJson.forEach((json) => {
                    if (json === catalog) return;
                    const list = Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
                    rawItems = rawItems.concat(list);
                });

                rawItems = rawItems.filter((item) => item && typeof item === "object");
                if (rawItems.length === 0) throw new Error(`${sourceLabel}导入失败：未找到题目JSON`);

                const questionsToSave = [];
                let matchedCount = 0;
                const chapterQuestionCounts = {};

                rawItems.forEach((q) => {
                    const isEssay = q.type === "essay" || q.isEssay === true;
                    const chapId = isEssay
                        ? chapterTitleToId[String(q.chapter || q.chapter_title || "").trim()]
                        : String(q.chapter_id || q.chapterId || "");

                    if (!chapId || !validChapIds.has(chapId)) return;

                    chapterQuestionCounts[chapId] = (chapterQuestionCounts[chapId] || 0) + 1;
                    const localIndex = String(chapterQuestionCounts[chapId]).padStart(3, "0");
                    const id = String(q.id || `${chapId}_${isEssay ? "essay" : "q"}_${localIndex}`);
                    const answerMeta = this.getQuestionTypeMeta(q.answer || q.a || "");
                    const standardQ = isEssay
                        ? {
                            id,
                            chapterId: chapId,
                            text: q.content || q.title || q.text || "无题干",
                            options: {},
                            answer: q.answer || q.a || q.reference_answer || q.referenceAnswer || "",
                            is_Multiple: false,
                            isEssay: true,
                            type: "essay",
                            explanation: q.explanation || q.explain || q.analysis || q.analysisText || "",
                            sourceFile: q.__sourceFile || "",
                            bankDir: meta.bankDir || "",
                        }
                        : {
                            id,
                            chapterId: chapId,
                            text: q.title || q.s || q.text || "无题干",
                            options: this.normalizeOptions(q.option || q.o || q.options),
                            answer: answerMeta.answer,
                            is_Multiple: answerMeta.is_Multiple,
                            isEssay: false,
                            explanation: q.explain || q.analysis || q.analysisText || q.m || q.explanation || "暂无解析",
                            sourceFile: q.__sourceFile || "",
                            bankDir: meta.bankDir || "",
                        };

                    questionsToSave.push(standardQ);
                    subject.totalQuestions++;
                    const chapObj = subject.chapters.find((c) => c.id === chapId);
                    if (chapObj) chapObj.count++;
                    matchedCount++;
                });

                if (matchedCount === 0) {
                    throw new Error(`${sourceLabel}导入失败：题目与目录章节完全不匹配`);
                }

                await DB.saveData(subject, questionsToSave);

                return {
                    success: true,
                    count: matchedCount,
                    subjectName: subject.title,
                };
            },

            async executeRwsg(catalogJsonList, questionsJsonList, meta = {}) {
                const catalogs = Array.isArray(catalogJsonList) ? catalogJsonList : [catalogJsonList].filter(Boolean);
                const allJson = [...catalogs, ...(questionsJsonList || [])].filter(Boolean);
                const getRwsgList = (json) => Array.isArray(json) ? json : (Array.isArray(json?.data) ? json.data : []);
                const isRwsgCatalog = (json) => {
                    const list = getRwsgList(json);
                    return list.some((item) => String(item?.parent_id) === "0" && Array.isArray(item?.children));
                };

                const commonMeta = {
                    source: meta.source || "人卫学习指导",
                    sourceKey: meta.sourceKey || "人卫学习指导",
                    sourceLabel: meta.sourceLabel || "人卫学习指导",
                    subscribeId: meta.subscribeId || "",
                    bankName: meta.bankName || "",
                    bankDir: meta.bankDir || "",
                    bankMode: meta.bankMode || "人卫学习指导",
                    isDownloaded: meta.isDownloaded === false ? false : true,
                };

                const catalog = allJson.find(isRwsgCatalog);
                if (!catalog) throw new Error("人卫学习指导导入失败：未找到目录JSON");

                const catalogList = getRwsgList(catalog);
                const root = catalogList.find((item) => String(item?.parent_id) === "0" && Array.isArray(item?.children));
                if (!root) throw new Error("人卫学习指导导入失败：目录JSON缺少根章节");

                const subject = {
                    id: String(root.chapter_id || `rwsg_${Date.now()}`),
                    title: root.title || meta.bankName || "人卫学习指导",
                    ...commonMeta,
                    chapters: [],
                    totalQuestions: 0,
                };

                const validChapIds = new Set();
                (root.children || []).forEach((child) => {
                    const chapId = String(child.chapter_id || "");
                    if (!chapId) return;
                    validChapIds.add(chapId);
                    subject.chapters.push({
                        id: chapId,
                        title: child.title || "未知章节",
                        count: 0,
                    });
                });

                let rawItems = [];
                allJson.forEach((json) => {
                    if (isRwsgCatalog(json)) return;
                    const list = getRwsgList(json);
                    rawItems = rawItems.concat(list);
                });

                rawItems = rawItems.filter((item) => item && typeof item === "object");
                if (rawItems.length === 0) throw new Error("人卫学习指导导入失败：未找到题目JSON");

                const questionsToSave = [];
                let matchedCount = 0;

                rawItems.forEach((q) => {
                    const chapId = String(q.chapter_id || "");
                    if (!q.id || !chapId || !validChapIds.has(chapId)) return;

                    const isEssay = q.type === "essay" || q.isEssay === true;
                    const answerMeta = this.getQuestionTypeMeta(q.answer || q.a || "");
                    const standardQ = isEssay
                        ? {
                            id: String(q.id),
                            chapterId: chapId,
                            text: q.content || q.title || q.text || "无题干",
                            options: {},
                            answer: q.answer || q.a || q.reference_answer || q.referenceAnswer || "",
                            is_Multiple: false,
                            isEssay: true,
                            type: "essay",
                            explanation: q.explanation || q.explain || q.analysis || q.analysisText || "",
                            sourceFile: q.__sourceFile || "",
                            bankDir: meta.bankDir || "",
                        }
                        : {
                            id: String(q.id),
                            chapterId: chapId,
                            text: q.title || q.s || q.text || "无题干",
                            options: this.normalizeOptions(q.option || q.o || q.options),
                            answer: answerMeta.answer,
                            is_Multiple: answerMeta.is_Multiple,
                            isEssay: false,
                            explanation: q.explain || q.analysis || q.analysisText || q.m || q.explanation || "暂无解析",
                            sourceFile: q.__sourceFile || "",
                            bankDir: meta.bankDir || "",
                        };

                    questionsToSave.push(standardQ);
                    subject.totalQuestions++;
                    const chapObj = subject.chapters.find((c) => c.id === chapId);
                    if (chapObj) chapObj.count++;
                    matchedCount++;
                });

                if (matchedCount === 0) {
                    throw new Error("人卫学习指导导入失败：题目与目录章节完全不匹配");
                }

                await DB.saveData(subject, questionsToSave);

                return {
                    success: true,
                    count: matchedCount,
                    subjectName: subject.title,
                };
            }       
        };
        // <DATA_IMPORTER_END>
