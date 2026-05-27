import { useMemo, useState } from "react";
import { Header, Button } from "../components/ui";
import { BACKEND_API_BASE_URL } from "../lib/apiBase";
import { DB } from "../lib/db";
import { pb, AUTH_COLLECTION, getCurrentUser } from "../lib/pb";

const boxClass =
  "w-full bg-white rounded-xl border border-gray-200 shadow-sm px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-blue-300 transition placeholder:text-gray-400";

const hintClass = "mt-1 text-xs font-bold text-red-500";

const isValidEmail = (value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value || "").trim());
const isValidPhone = (value) => /^\d{11}$/.test(String(value || "").trim());

export const AccountView = ({ onBack, onLogout }) => {
  const user = getCurrentUser();
  const [profile, setProfile] = useState({
    username: user?.username || "",
    phone: user?.phone || "",
  });
  const [emailForm, setEmailForm] = useState({
    email: user?.email || "",
    otpId: "",
    code: "",
  });
  const [passwordForm, setPasswordForm] = useState({
    otpId: "",
    code: "",
    password: "",
    password2: "",
  });
  const [destroyForm, setDestroyForm] = useState({
    phrase: "",
    password: "",
  });
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState("");

  const profileError = useMemo(() => {
    if (!profile.username.trim()) return "用户名不能为空";
    if (!isValidPhone(profile.phone)) return "手机号需为 11 位数字";
    return "";
  }, [profile]);

  const emailError = useMemo(() => {
    if (!isValidEmail(emailForm.email)) return "邮箱格式不正确";
    if (emailForm.otpId && !emailForm.code.trim()) return "请输入邮箱验证码";
    return "";
  }, [emailForm]);

  const passwordError = useMemo(() => {
    if (!passwordForm.otpId) return "";
    if (!passwordForm.code.trim()) return "请输入邮箱验证码";
    if (passwordForm.password.length < 8) return "新密码未到 8 位";
    if (passwordForm.password !== passwordForm.password2) return "两次新密码不一致";
    return "";
  }, [passwordForm]);

  const destroyReady =
    destroyForm.phrase === "销毁账户" && !!destroyForm.password && !busy;

  const handleLogout = async () => {
    pb.authStore.clear();
    onLogout?.();
  };

  const refreshLocalUser = async () => {
    await pb.collection(AUTH_COLLECTION).authRefresh();
  };

  const sendOtp = async (target) => {
    if (!user?.email) {
      setStatus("❌ 当前账户没有邮箱，无法发送验证码。");
      return;
    }

    setBusy(target);
    setStatus("正在发送验证码...");
    try {
      const result = await pb.collection(AUTH_COLLECTION).requestOTP(user.email);
      if (target === "email") {
        setEmailForm((prev) => ({ ...prev, otpId: result.otpId, code: "" }));
      } else {
        setPasswordForm((prev) => ({ ...prev, otpId: result.otpId, code: "" }));
      }
      setStatus("验证码已发送到当前邮箱。");
    } catch (e) {
      setStatus("❌ " + (e?.message || "验证码发送失败"));
    } finally {
      setBusy("");
    }
  };

  const saveProfile = async () => {
    if (profileError || busy) return;

    setBusy("profile");
    setStatus("正在保存用户名和手机号...");
    try {
      await pb.collection(AUTH_COLLECTION).update(user.id, {
        username: profile.username.trim(),
        phone: profile.phone.trim(),
      });
      await refreshLocalUser();
      setStatus("✅ 用户名和手机号已更新。");
    } catch (e) {
      const data = e?.response?.data || {};
      if (data.username) setStatus("❌ 用户名已被注册");
      else if (data.phone) setStatus("❌ 手机号已被注册");
      else setStatus("❌ " + (e?.message || "保存失败"));
    } finally {
      setBusy("");
    }
  };

  const saveEmail = async () => {
    if (emailError || !emailForm.otpId || busy) return;

    setBusy("email");
    setStatus("正在验证邮箱并保存...");
    try {
      const auth = await pb
        .collection(AUTH_COLLECTION)
        .authWithOTP(emailForm.otpId, emailForm.code.trim());
      await pb.collection(AUTH_COLLECTION).update(auth.record.id, {
        email: emailForm.email.trim(),
      });
      await refreshLocalUser();
      setEmailForm((prev) => ({ ...prev, otpId: "", code: "" }));
      setStatus("✅ 邮箱已更新。");
    } catch (e) {
      const data = e?.response?.data || {};
      if (data.email) setStatus("❌ 邮箱已被注册或格式不正确");
      else setStatus("❌ " + (e?.message || "邮箱更新失败"));
    } finally {
      setBusy("");
    }
  };

  const savePassword = async () => {
    if (passwordError || !passwordForm.otpId || busy) return;

    setBusy("password");
    setStatus("正在修改密码...");
    try {
      const auth = await pb
        .collection(AUTH_COLLECTION)
        .authWithOTP(passwordForm.otpId, passwordForm.code.trim());
      await pb.collection(AUTH_COLLECTION).update(auth.record.id, {
        password: passwordForm.password,
        passwordConfirm: passwordForm.password2,
      });
      setPasswordForm({ otpId: "", code: "", password: "", password2: "" });
      setStatus("✅ 密码已更新。");
    } catch (e) {
      setStatus("❌ " + (e?.message || "密码更新失败"));
    } finally {
      setBusy("");
    }
  };

  const destroyAccount = async () => {
    if (!destroyReady) return;

    setBusy("destroy");
    setStatus("正在销毁账户...");
    try {
      const response = await fetch(`${BACKEND_API_BASE_URL}/api/auth/destroy-account`, {
        method: "POST",
        headers: {
          Authorization: pb.authStore.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password: destroyForm.password }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.detail || "销毁账户失败");

      await DB.clearAllLocalData().catch(() => false);
      await DB.destroyDatabase().catch(() => false);
      localStorage.clear();
      pb.authStore.clear();
      onLogout?.();
    } catch (e) {
      setStatus("❌ " + (e?.message || "销毁账户失败"));
    } finally {
      setBusy("");
    }
  };

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col bg-gray-50">
        <Header title="账户" onBack={onBack} />
        <main className="flex-1 p-4 max-w-md mx-auto w-full space-y-4">
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
            <div className="font-bold text-gray-800">当前为本地游客</div>
            <div className="mt-2 text-sm leading-6 text-gray-500">
              可以正常刷题，记录保存在本机。登录后可使用云端同步。
            </div>
          </div>

          <Button className="w-full py-3" onClick={onLogout}>
            去登录 / 注册
          </Button>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-gray-50">
      <Header title="账户" onBack={onBack} />
      <main className="flex-1 p-4 max-w-md mx-auto w-full space-y-4">
        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
          <div className="text-xs text-gray-500 mb-1">当前登录</div>
          <div className="font-bold text-gray-800">
            {user?.username || user?.phone || user?.email || "Unknown"}
          </div>
          <div className="mt-3 space-y-1 text-sm text-gray-600">
            <div>用户名：{user?.username || "未填写"}</div>
            <div>手机：{user?.phone || "未填写"}</div>
            <div>邮箱：{user?.email || "未填写"}</div>
          </div>
        </section>

        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-3">
          <div className="font-bold text-gray-800">基本信息</div>
          <input
            className={boxClass}
            placeholder="用户名"
            value={profile.username}
            onChange={(e) => setProfile((prev) => ({ ...prev, username: e.target.value }))}
          />
          <input
            className={boxClass}
            placeholder="手机号"
            value={profile.phone}
            onChange={(e) => setProfile((prev) => ({ ...prev, phone: e.target.value }))}
          />
          {profileError ? <div className={hintClass}>{profileError}</div> : null}
          <Button className="w-full py-3" onClick={saveProfile} disabled={!!profileError || !!busy}>
            {busy === "profile" ? "保存中..." : "保存基本信息"}
          </Button>
        </section>

        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-3">
          <div className="font-bold text-gray-800">修改邮箱</div>
          <input
            className={boxClass}
            placeholder="新邮箱"
            value={emailForm.email}
            onChange={(e) => setEmailForm((prev) => ({ ...prev, email: e.target.value }))}
          />
          {emailForm.otpId ? (
            <input
              className={boxClass}
              placeholder="当前邮箱验证码"
              value={emailForm.code}
              onChange={(e) => setEmailForm((prev) => ({ ...prev, code: e.target.value }))}
            />
          ) : null}
          {emailError ? <div className={hintClass}>{emailError}</div> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="py-3" onClick={() => sendOtp("email")} disabled={!!busy}>
              {busy === "email" ? "发送中..." : "发送验证码"}
            </Button>
            <Button className="py-3" onClick={saveEmail} disabled={!!emailError || !emailForm.otpId || !!busy}>
              保存邮箱
            </Button>
          </div>
        </section>

        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-3">
          <div className="font-bold text-gray-800">修改密码</div>
          {passwordForm.otpId ? (
            <>
              <input
                className={boxClass}
                placeholder="当前邮箱验证码"
                value={passwordForm.code}
                onChange={(e) => setPasswordForm((prev) => ({ ...prev, code: e.target.value }))}
              />
              <input
                className={boxClass}
                placeholder="新密码（至少 8 位）"
                type="password"
                value={passwordForm.password}
                onChange={(e) => setPasswordForm((prev) => ({ ...prev, password: e.target.value }))}
              />
              <input
                className={boxClass}
                placeholder="再输一次新密码"
                type="password"
                value={passwordForm.password2}
                onChange={(e) => setPasswordForm((prev) => ({ ...prev, password2: e.target.value }))}
              />
            </>
          ) : (
            <div className="text-sm leading-6 text-gray-500">
              修改密码前需要先验证当前邮箱。
            </div>
          )}
          {passwordError ? <div className={hintClass}>{passwordError}</div> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" className="py-3" onClick={() => sendOtp("password")} disabled={!!busy}>
              {busy === "password" ? "发送中..." : "发送验证码"}
            </Button>
            <Button
              className="py-3"
              onClick={savePassword}
              disabled={!!passwordError || !passwordForm.otpId || !!busy}
            >
              保存密码
            </Button>
          </div>
        </section>

        <Button variant="danger" className="w-full py-3" onClick={handleLogout} disabled={!!busy}>
          退出登录
        </Button>

        <section className="bg-white rounded-xl border border-red-200 shadow-sm p-5 space-y-3">
          <div className="font-bold text-red-600">销毁账户</div>
          <div className="text-sm leading-6 text-gray-500">
            这会删除账户、本地存档和云端存档。操作完成后无法恢复。
          </div>
          <input
            className={boxClass}
            placeholder="输入：销毁账户"
            value={destroyForm.phrase}
            onChange={(e) => setDestroyForm((prev) => ({ ...prev, phrase: e.target.value }))}
          />
          <input
            className={boxClass}
            placeholder="账户密码"
            type="password"
            value={destroyForm.password}
            onChange={(e) => setDestroyForm((prev) => ({ ...prev, password: e.target.value }))}
          />
          <Button variant="danger" className="w-full py-3" onClick={destroyAccount} disabled={!destroyReady}>
            {busy === "destroy" ? "销毁中..." : "销毁账户"}
          </Button>
        </section>

        {status ? (
          <div
            className={`text-center text-sm font-bold ${
              status.startsWith("❌") ? "text-red-500" : "text-green-600"
            }`}
          >
            {status}
          </div>
        ) : null}
      </main>
    </div>
  );
};
