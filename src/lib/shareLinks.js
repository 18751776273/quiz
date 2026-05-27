import { DB } from "./db";
import {
  addLibraryItem,
  getLocalLibrarySnapshot,
} from "./librarySync";
import {
  fetchStaticBankIndex,
  getStaticBankSubscribeId,
  subscribeStaticBank,
} from "./staticQuestionBank";

const trimSlashes = (value = "") => String(value || "").replace(/^\/+|\/+$/g, "");

export function getSharePathForBank(bank) {
  const mode = trimSlashes(bank?.mode || "");
  const name = trimSlashes(bank?.name || bank?.dir || bank?.id || "");
  if (!mode || !name) return "/";
  return `/${encodeURIComponent(mode)}/${encodeURIComponent(name)}`;
}

export function getShareUrlForBank(bank) {
  return `${window.location.origin}${getSharePathForBank(bank)}`;
}

export function parseSharedBankPath(pathname = window.location.pathname) {
  const parts = trimSlashes(pathname)
    .split("/")
    .filter(Boolean)
    .map((part) => decodeURIComponent(part));

  if (parts.length < 2) return null;

  return {
    mode: parts[0],
    name: parts.slice(1).join("/"),
  };
}

const normalize = (value = "") => String(value || "").trim().toLowerCase();

function findBank(indexData, shared) {
  if (!shared) return null;

  const mode = normalize(shared.mode);
  const name = normalize(shared.name);

  return (indexData?.banks || []).find((bank) => {
    const bankMode = normalize(bank?.mode);
    const bankName = normalize(bank?.name);
    const dirTail = normalize(String(bank?.dir || "").split("/").pop());
    return bankMode === mode && (bankName === name || dirTail === name);
  }) || null;
}

export async function openSharedBank(pathname = window.location.pathname) {
  const shared = parseSharedBankPath(pathname);
  if (!shared) return null;

  const indexData = await fetchStaticBankIndex();
  const bank = findBank(indexData, shared);
  if (!bank) {
    throw new Error(`未找到分享题库：${shared.mode}/${shared.name}`);
  }

  const subscribeId = getStaticBankSubscribeId(bank);
  const localSubjects = await DB.getSubjects();
  let subject = (localSubjects || []).find(
    (item) => String(item?.subscribeId || "") === subscribeId
  );

  if (!subject) {
    const librarySnapshot = await getLocalLibrarySnapshot();
    const exists = librarySnapshot.some((item) => item.subscribeId === subscribeId);

    if (!exists) {
      await addLibraryItem({
        subscribeId,
        bankName: bank?.name || bank?.dir || "未命名题库",
        sourceKey: String(bank?.mode || "unknown").toLowerCase(),
        sourceLabel: bank?.mode || "未知来源",
      });
    }

    await subscribeStaticBank(bank);

    const latestSubjects = await DB.getSubjects();
    subject = (latestSubjects || []).find(
      (item) => String(item?.subscribeId || "") === subscribeId
    );
  }

  if (!subject) {
    throw new Error("题库已下载，但未找到本地科目数据");
  }

  return subject;
}
