import { useEffect, useState } from "react";

// Views
import { HomeView } from "./views/HomeView";
import { ChaptersView } from "./views/ChaptersView";
import { QuizView } from "./views/QuizView";
import { AuthView } from "./views/AuthView";
import { AccountView } from "./views/AccountView";
import { SubscribeView } from "./views/SubscribeView";
import { ManageSubjectsView } from "./views/ManageSubjectsView";

import { pb, refreshAuthIfNeeded } from "./lib/pb";
import { ensureProgressReadyForCurrentUser } from "./lib/progressSync";

import { ensureLibraryReadyForCurrentUser } from "./lib/librarySync";
import { openSharedBank, parseSharedBankPath } from "./lib/shareLinks";

const App = () => {
  const [route, setRoute] = useState({ view: "home", params: {} });
  const [booting, setBooting] = useState(true);
  const [showGuestNotice, setShowGuestNotice] = useState(() => {
    const key = "guest_mode_notice_seen";
    const value = localStorage.getItem(key);
    if (value === null) {
      localStorage.setItem(key, "0");
      return true;
    }
    return value !== "1";
  });

  const navigate = (viewName, params = {}) => {
    window.history.pushState({ view: viewName, params }, "");
    setRoute({ view: viewName, params });
    window.scrollTo(0, 0);
  };

  useEffect(() => {
    let timer = null;
    let cancelled = false;

    (async () => {
      const sharedPath = parseSharedBankPath();
      const hasLocal = !!pb.authStore.model;

      if (hasLocal) {
        const ok = await refreshAuthIfNeeded();

        if (ok) {
          await ensureProgressReadyForCurrentUser().catch((e) => {
            console.error("进度初始化失败", e);
          });

          await ensureLibraryReadyForCurrentUser().catch((e) => {
            console.error("题库同步初始化失败", e);
          });

          timer = setInterval(() => {
            refreshAuthIfNeeded().catch(() => {});
          }, 8 * 60 * 1000);
        } else {
          pb.authStore.clear();
        }
      }

      if (sharedPath) {
        try {
          const subject = await openSharedBank();
          if (cancelled) return;
          const nextRoute = { view: "chapters", params: { subject } };
          setRoute(nextRoute);
          window.history.replaceState(nextRoute, "", window.location.pathname);
          setBooting(false);
          return;
        } catch (e) {
          console.error("分享链接打开失败", e);
          alert(e?.message || "分享链接打开失败");
        }
      }

      if (!hasLocal) {
        if (cancelled) return;
        setRoute({ view: "home", params: {} });
        window.history.replaceState({ view: "home", params: {} }, "");
        setBooting(false);
        return;
      }

      if (cancelled) return;

      const initialView = "home";
      setRoute({ view: initialView, params: {} });
      window.history.replaceState({ view: initialView, params: {} }, "");
      setBooting(false);
    })();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const handlePopState = (event) => {
      if (event.state && event.state.view) {
        setRoute({ view: event.state.view, params: event.state.params });
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  if (booting) {
    return (
      <div className="min-h-screen flex items-center justify-center text-gray-400">
        正在打开题库...
      </div>
    );
  }

  const renderContent = () => {
    switch (route.view) {
      case "auth":
        return <AuthView onAuthed={() => navigate("home")} />;

      case "home":
        return <HomeView onNavigate={navigate} />;

      case "account":
        return (
          <AccountView
            onBack={() => window.history.back()}
            onLogout={() => navigate("auth")}
          />
        );

      case "subscribe":
        return (
          <SubscribeView
            onNavigate={navigate}
            onBack={() => window.history.back()}
          />
        );

      case "manage":
        return (
          <ManageSubjectsView
            onNavigate={navigate}
            onBack={() => window.history.back()}
          />
        );

      case "chapters":
        return (
          <ChaptersView
            params={route.params}
            onNavigate={navigate}
            onBack={() => window.history.back()}
          />
        );

      case "quiz":
        return (
          <QuizView
            params={route.params}
            onBack={() => window.history.back()}
          />
        );

      default:
        return <HomeView onNavigate={navigate} />;
    }
  };

  const handleGuestNoticeOk = () => {
    localStorage.setItem("guest_mode_notice_seen", "1");
    setShowGuestNotice(false);
  };

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden antialiased text-gray-800 font-sans">
      {renderContent()}

      {showGuestNotice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-5 shadow-2xl">
            <div className="text-lg font-bold text-gray-900">提示</div>
            <div className="mt-3 text-sm leading-6 text-gray-600">
              登录可享受云端同步，实现多设备刷题丝滑切换。不登录也可正常刷题，只是记录完全保存于本地。点击右上角注册登录~
            </div>
            <button
              onClick={handleGuestNoticeOk}
              className="mt-5 inline-flex w-full items-center justify-center rounded-lg bg-blue-600 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-blue-700"
            >
              我已知晓
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
