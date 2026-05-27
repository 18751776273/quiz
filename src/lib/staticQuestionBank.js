import { DB } from "./db";
import { Importer } from "./importer";
import { queueLibrarySummaryRefresh } from "./librarySync";

// 1. 新增：定义你的后端服务器绝对地址（解决安卓 WebView 找不到本地文件的问题）
const BASE_HOST = "https://api.mol6021023.site";

// 2. 修改：废弃原本的静态 index.json，改为请求你在 PocketBase 写的动态接口
const STATIC_INDEX_URL = `${BASE_HOST}/api/tiku_index?t=${Date.now()}`;

const BANK_CATALOG_CACHE_PREFIX = "ykb_bank_catalogs_v2";
const SHARED_CACHE_KEY = "ykb_shared_catalogs_v2";

const encodePathPart = (segment) =>
  String(segment)
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");

// 3. 修改：让后续拉取所有具体的题目 JSON 文件时，都带上这个绝对域名
const buildStaticJsonUrl = (...segments) =>
  `${BASE_HOST}/${["tiku_data", ...segments].map(encodePathPart).join("/")}`;

const is522LikeMode = (mode) => {
  const value = String(mode || "").trim().toLowerCase();
  return value === "522";
};

const isRwsgMode = (mode) => {
  const value = String(mode || "").trim();
  return value === "人卫学习指导";
};

const fetchJson = async (url) => {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`下载失败：${res.status} ${url}`);
  }
  return await res.json();
};

const annotateQuestionSource = (json, filename) => {
  const list = Importer.findList(json);
  (list || []).forEach((item) => {
    if (item && typeof item === "object") {
      item.__sourceFile = filename;
      if (item.data && typeof item.data === "object") {
        item.data.__sourceFile = filename;
      }
    }
  });
  return json;
};

async function fetchAllJsonFiles(urlBase, currentRelPath = "") {
  const fetchUrl = currentRelPath 
    ? `${urlBase}/${encodePathPart(currentRelPath)}/`
    : `${urlBase}/`;
  
  const entries = await fetchJson(fetchUrl);
  const results = [];
  
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue; // 过滤隐藏文件
    
    // 拼接相对路径（比如：第一章/q1.json）
    const nextRelPath = currentRelPath ? `${currentRelPath}/${entry.name}` : entry.name;
    
    if (entry.type === 'directory') {
      // 如果是文件夹，递归进去继续扫！
      const nested = await fetchAllJsonFiles(urlBase, nextRelPath);
      results.push(...nested);
    } else if (entry.type === 'file' && entry.name.toLowerCase().endsWith('.json') && entry.name !== 'index.json') {
      // 扫到真正的 json 文件，加入列表
      results.push(nextRelPath);
    }
  }
  return results;
}

// 👇 替换掉原有的 fetchStaticBankIndex 函数
export async function fetchStaticBankIndex() {
  try {
    const rootEntries = await fetchJson(`${BASE_HOST}/tiku_data/`);
    const banks = [];

    for (const bankEntry of rootEntries) {
      if (bankEntry.type !== 'directory' || bankEntry.name.startsWith('.')) continue;
      
      const bankType = bankEntry.name; // 外层平台文件夹
      const bankBaseUrl = `${BASE_HOST}/tiku_data/${encodeURIComponent(bankType)}`;
      const secondLevelEntries = await fetchJson(`${bankBaseUrl}/`);
      const isFlatSubjectMode = is522LikeMode(bankType) || isRwsgMode(bankType);

      // 1. 处理 "目录" 文件夹 (支持递归)
      let catalogFiles = [];
      const hasCatalogDir = secondLevelEntries.some(e => e.type === 'directory' && e.name === '目录');
      if (hasCatalogDir && !isFlatSubjectMode) {
        catalogFiles = await fetchAllJsonFiles(`${bankBaseUrl}/${encodeURIComponent('目录')}`);
      }

      // 2. 遍历底下的科目文件夹
      for (const entry of secondLevelEntries) {
        if (entry.type !== 'directory' || entry.name === '目录' || entry.name.startsWith('.')) continue;
        
        const subjectName = entry.name;
        // 🚨 删掉了这里的 fetchAllJsonFiles 深度扫描！
        // 直接把表层信息推入数组即可，极大提升加载速度
        banks.push({
          id: `${bankType}/${subjectName}`,
          name: subjectName,
          dir: `${bankType}/${subjectName}`,
          mode: bankType,
          catalogDir: isFlatSubjectMode ? `${bankType}/${subjectName}` : `${bankType}/目录`,
          catalogFiles,
          // questionFiles 不在这里获取了
        });
      }
    }

    banks.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));

    return {
      version: 2,
      generatedAt: new Date().toISOString(),
      banks,
      yikaobang: banks.filter((item) => String(item.mode || "").toLowerCase() === "yikaobang"),
      other: [],
    };

  } catch (err) {
    console.error("题库目录拉取失败", err);
    throw err;
  }
}

export function getStaticBankSubscribeId(bank) {
  const raw = bank?.dir || bank?.id || bank?.name || "unknown";
  return `static:${String(raw)}`;
}

export function mergeCatalogJsonList(jsonList) {
  const merged = [];

  (jsonList || []).forEach((json) => {
    const list = Importer.findList(json);
    if (Array.isArray(list) && list.length) {
      merged.push(...list);
    }
  });

  return merged;
}

export async function getCachedSharedCatalogs() {
  const cached = await DB.getMeta(SHARED_CACHE_KEY);
  if (!Array.isArray(cached?.files)) return null;
  return cached.files.map((item) => item.data);
}

export async function ensureSharedYkbCatalogsCached(indexData) {
  const catalogDir = indexData?.catalogDir || "章节目录";
  const sharedCatalogs = Array.isArray(indexData?.sharedCatalogs)
    ? indexData.sharedCatalogs
    : [];

  if (sharedCatalogs.length === 0) {
    throw new Error("index.json 缺少 sharedCatalogs");
  }

  const cached = await DB.getMeta(SHARED_CACHE_KEY);
  const sameCatalogDir = cached?.catalogDir === catalogDir;
  const sameFileList =
    JSON.stringify(cached?.sharedCatalogs || []) === JSON.stringify(sharedCatalogs);

  if (
    sameCatalogDir &&
    sameFileList &&
    Array.isArray(cached?.files) &&
    cached.files.length === sharedCatalogs.length
  ) {
    return cached.files.map((item) => item.data);
  }

  const files = await Promise.all(
    sharedCatalogs.map(async (filename) => ({
      name: filename,
      data: await fetchJson(buildStaticJsonUrl(catalogDir, filename)),
    }))
  );

  await DB.setMeta(SHARED_CACHE_KEY, {
    catalogDir,
    sharedCatalogs,
    files,
    cachedAt: Date.now(),
  });

  return files.map((item) => item.data);
}

export async function subscribeStaticBank(bank) {
  const dir = bank?.dir || bank?.id || bank?.name;

  if (!dir) {
    throw new Error("静态题库缺少目录名");
  }

  const subjectBaseUrl = `${BASE_HOST}/tiku_data/${encodeURIComponent(bank.mode)}/${encodeURIComponent(bank.name)}`;
  const questionFiles = await fetchAllJsonFiles(subjectBaseUrl);

  if (questionFiles.length === 0) {
    throw new Error(`题库「${bank?.name || dir}」没有可下载的题目文件`);
  }

  // 来源归一化：sourceLabel 用于显示，sourceKey 用于主页分组
  const rawMode = String(bank?.mode || "").trim();

  const sourceAliasMap = {
    "yikaobang": { sourceKey: "yikaobang", sourceLabel: "医考帮" },
    "医考帮": { sourceKey: "yikaobang", sourceLabel: "医考帮" },

    "zhuoyue": { sourceKey: "zhuoyue", sourceLabel: "卓越" },
    "卓越": { sourceKey: "zhuoyue", sourceLabel: "卓越" },

    "jiguang": { sourceKey: "jiguang", sourceLabel: "极光" },
    "极光": { sourceKey: "jiguang", sourceLabel: "极光" },

    "fojiao": { sourceKey: "fojiao", sourceLabel: "佛脚" },
    "佛脚": { sourceKey: "fojiao", sourceLabel: "佛脚" },

    "522": { sourceKey: "522", sourceLabel: "522" },
    "人卫学习指导": { sourceKey: "人卫学习指导", sourceLabel: "人卫学习指导" },

  };

  const normalized = 
    sourceAliasMap[rawMode] ||
    sourceAliasMap[rawMode.toLowerCase()] ||
    {
      sourceKey: rawMode ? rawMode.toLowerCase() : "unknown",
      sourceLabel: rawMode || "未知来源",
    };

  const importMeta = {
    source: rawMode || normalized.sourceLabel,
    sourceKey: normalized.sourceKey,
    sourceLabel: normalized.sourceLabel,
    subscribeId: getStaticBankSubscribeId(bank),
    bankName: bank?.name || bank?.dir || "未命名题库",
    bankDir: bank?.dir || "",
    bankMode: bank?.mode || normalized.sourceKey,
    isDownloaded: true,
  };

  if (is522LikeMode(normalized.sourceKey)) {
    const jsonList = await Promise.all(
      questionFiles.map(async (filename) =>
        annotateQuestionSource(await fetchJson(buildStaticJsonUrl(dir, filename)), filename)
      )
    );
    const result = await Importer.execute522(jsonList, [], importMeta);
    await queueLibrarySummaryRefresh(importMeta.subscribeId).catch(() => false);
    return result;
  }

  if (isRwsgMode(normalized.sourceKey)) {
    const jsonList = await Promise.all(
      questionFiles.map(async (filename) =>
        annotateQuestionSource(await fetchJson(buildStaticJsonUrl(dir, filename)), filename)
      )
    );
    const result = await Importer.executeRwsg(jsonList, [], importMeta);
    await queueLibrarySummaryRefresh(importMeta.subscribeId).catch(() => false);
    return result;
  }

  const catalogJsonList = await ensureBankCatalogsCached(bank);
  if (!catalogJsonList || catalogJsonList.length === 0) {
    throw new Error("目录文件加载失败");
  }

  const questionsJsonList = await Promise.all(
    questionFiles.map(async (filename) =>
      annotateQuestionSource(await fetchJson(buildStaticJsonUrl(dir, filename)), filename)
    )
  );

  if (normalized.sourceKey === "zhuoyue") {
    const result = await Importer.executezhuoyue(catalogJsonList, questionsJsonList, importMeta);
    await queueLibrarySummaryRefresh(importMeta.subscribeId).catch(() => false);
    return result;

  } else if (normalized.sourceKey === "jiguang") {
    const result = await Importer.executeJiGuang(catalogJsonList, questionsJsonList, importMeta);
    await queueLibrarySummaryRefresh(importMeta.subscribeId).catch(() => false);
    return result;

  } else if (normalized.sourceKey === "yikaobang") {
    const mergedCatalogJson = mergeCatalogJsonList(catalogJsonList);
    if (!mergedCatalogJson.length) throw new Error("目录缓存为空，无法导入题库");
    const result = await Importer.executeYiKaoBang(mergedCatalogJson, questionsJsonList, importMeta);
    await queueLibrarySummaryRefresh(importMeta.subscribeId).catch(() => false);
    return result;

  } else {
    throw new Error(`暂不支持的题库解析格式: ${bank?.mode || "未知"}`);
  }
}

function getBankCatalogCacheKey(bank) {
  const raw = bank?.dir || bank?.id || bank?.name || "unknown";
  return `${BANK_CATALOG_CACHE_PREFIX}:${String(raw)}`;
}

export async function getCachedBankCatalogs(bank) {
  const cached = await DB.getMeta(getBankCatalogCacheKey(bank));
  if (!Array.isArray(cached?.files)) return null;
  return cached.files.map((item) => item.data);
}

export async function ensureBankCatalogsCached(bank) {
  const catalogDir = bank?.catalogDir || "";
  let catalogFiles = Array.isArray(bank?.catalogFiles) ? bank.catalogFiles : [];

  if (!catalogDir) {
    throw new Error("题库缺少 catalogDir");
  }

  if (catalogFiles.length === 0) {
    throw new Error(`题库「${bank?.name || bank?.dir || "未知"}」缺少目录文件`);
  }

  const cacheKey = getBankCatalogCacheKey(bank);
  const cached = await DB.getMeta(cacheKey);

  const sameCatalogDir = cached?.catalogDir === catalogDir;
  const sameFileList =
    JSON.stringify(cached?.catalogFiles || []) === JSON.stringify(catalogFiles);

  if (
    sameCatalogDir &&
    sameFileList &&
    Array.isArray(cached?.files) &&
    cached.files.length === catalogFiles.length
  ) {
    return cached.files.map((item) => item.data);
  }

  const files = await Promise.all(
    catalogFiles.map(async (filename) => ({
      name: filename,
      data: await fetchJson(buildStaticJsonUrl(catalogDir, filename)),
    }))
  );

  await DB.setMeta(cacheKey, {
    catalogDir,
    catalogFiles,
    files,
    cachedAt: Date.now(),
  });

  return files.map((item) => item.data);
}
