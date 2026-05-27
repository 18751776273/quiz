import { useEffect, useMemo, useState } from "react";
import { Header, Button } from "../components/ui";
import { BACKEND_API_BASE_URL } from "../lib/apiBase";
import { pb, AUTH_COLLECTION } from "../lib/pb";
import { ensureProgressReadyForCurrentUser } from "../lib/progressSync";
import { ensureLibraryReadyForCurrentUser } from "../lib/librarySync";

export const AuthView = ({ onAuthed }) => {
  const [mode, setMode] = useState("login");
  const [account, setAccount] = useState(() => localStorage.getItem("last_login_account") || "");
  const [username, setUsername] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [otpId, setOtpId] = useState("");
  const [otpCode, setOtpCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [newPassword2, setNewPassword2] = useState("");
  const [status, setStatus] = useState("");
  const [touched, setTouched] = useState({});
  const [fieldErrors, setFieldErrors] = useState({});
  const [busy, setBusy] = useState(false);

  const isRegister = mode === "register";
  const isResetRequest = mode === "resetRequest";
  const isResetConfirm = mode === "resetConfirm";

  const validate = (showAll = false) => {
    const next = {};
    const shouldShow = (field, hasValue = false) => showAll || touched[field] || hasValue;
    const emailValue = email.trim();
    const phoneValue = phone.trim();

    if (isRegister) {
      if (shouldShow("username") && !username.trim()) next.username = "请输入用户名";
      if (shouldShow("phone", !!phoneValue)) {
        if (!phoneValue) next.phone = "请输入手机号";
        else if (!/^\d{11}$/.test(phoneValue)) next.phone = "手机号需为 11 位数字";
      }
      if (shouldShow("email", !!emailValue)) {
        if (!emailValue) next.email = "请输入邮箱";
        else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailValue)) {
          next.email = "邮箱格式不正确";
        }
      }
      if (shouldShow("password", !!password) && password.length < 8) next.password = "密码未到 8 位";
      if (shouldShow("password2", !!password2)) {
        if (!password2) next.password2 = "请再次输入密码";
        else if (password !== password2) next.password2 = "两次密码不一致";
      }
    }

    if (!isRegister && !isResetRequest && !isResetConfirm) {
      if (shouldShow("account") && !account.trim()) next.account = "请输入用户名、手机或邮箱";
      if (shouldShow("password", !!password) && password.length < 8) next.password = "密码未到 8 位";
    }

    if (isResetRequest && shouldShow("account") && !account.trim()) {
      next.account = "请输入用户名、手机或邮箱";
    }

    if (isResetConfirm) {
      if (shouldShow("otpCode") && !otpCode.trim()) next.otpCode = "请输入邮箱验证码";
      if (shouldShow("newPassword", !!newPassword) && newPassword.length < 8) {
        next.newPassword = "新密码未到 8 位";
      }
      if (shouldShow("newPassword2", !!newPassword2)) {
        if (!newPassword2) next.newPassword2 = "请再次输入新密码";
        else if (newPassword !== newPassword2) next.newPassword2 = "两次新密码不一致";
      }
    }

    return next;
  };

  const canSubmit = useMemo(() => {
    if (isResetRequest) return !!account.trim();
    if (isResetConfirm) {
      return !!otpId && !!otpCode.trim() && newPassword.length >= 8 && newPassword === newPassword2;
    }
    if (isRegister) {
      return (
        !!username.trim() &&
        /^\d{11}$/.test(phone.trim()) &&
        /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim()) &&
        password.length >= 8 &&
        password === password2
      );
    }
    if (!account.trim() || password.length < 8) return false;
    return true;
  }, [
    account,
    email,
    isRegister,
    isResetConfirm,
    isResetRequest,
    newPassword,
    newPassword2,
    otpCode,
    otpId,
    password,
    password2,
    phone,
    username,
  ]);

  useEffect(() => {
    setStatus("");
    setTouched({});
    setFieldErrors({});
  }, [mode]);

  useEffect(() => {
    setFieldErrors(validate(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, email, mode, newPassword, newPassword2, otpCode, password, password2, phone, username, touched]);

  const boxClass =
    "w-full bg-white rounded-2xl border border-gray-200 shadow-sm px-4 py-3 text-sm outline-none focus:ring-2 focus:ring-blue-300 transition placeholder:text-gray-400";

  const handleSubmit = async () => {
    const nextErrors = validate(true);
    setTouched({
      account: true,
      email: true,
      newPassword: true,
      newPassword2: true,
      otpCode: true,
      password: true,
      password2: true,
      phone: true,
      username: true,
    });
    setFieldErrors(nextErrors);

    if (Object.keys(nextErrors).length || !canSubmit || busy) return;

    setBusy(true);
    setStatus(
      isRegister
        ? "正在注册..."
        : isResetRequest
          ? "正在发送验证码..."
          : isResetConfirm
            ? "正在修改密码..."
            : "正在登录..."
    );

    try {
      if (isResetRequest) {
        const response = await fetch(`${BACKEND_API_BASE_URL}/api/auth/request-password-otp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ identity: account.trim() }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(result?.detail || "验证码发送失败");
        }
        setOtpId(result.otpId);
        setMode("resetConfirm");
        setStatus("验证码已发送到该账户对应邮箱。");
        return;
      }

      if (isResetConfirm) {
        const auth = await pb.collection(AUTH_COLLECTION).authWithOTP(otpId, otpCode.trim());
        await pb.collection(AUTH_COLLECTION).update(auth.record.id, {
          password: newPassword,
          passwordConfirm: newPassword2,
        });
        setPassword(newPassword);
        setAccount(auth.record.username || auth.record.phone || auth.record.email || account.trim());
        setStatus("密码已修改，正在同步数据...");
      } else {
        localStorage.setItem("last_login_account", isRegister ? username.trim() : account.trim());

        if (isRegister) {
          await pb.collection(AUTH_COLLECTION).create({
            username: username.trim(),
            phone: phone.trim(),
            email: email.trim(),
            password,
            passwordConfirm: password2,
            role: "user",
          });
        }

        await pb
          .collection(AUTH_COLLECTION)
          .authWithPassword(isRegister ? username.trim() : account.trim(), password);
      }

      try {
        setStatus("正在同步做题进度...");
        await ensureProgressReadyForCurrentUser();
      } catch (syncErr) {
        console.error("登录后进度初始化失败", syncErr);
      }

      try {
        setStatus("正在同步题库和统计...");
        await ensureLibraryReadyForCurrentUser();
      } catch (syncErr) {
        console.error("登录后题库初始化失败", syncErr);
      }

      setStatus("✅ 成功！");
      onAuthed?.();
    } catch (e) {
      const nextFieldErrors = {};
      const data = e?.response?.data || {};
      if (data.username) nextFieldErrors.username = "用户名已被注册";
      if (data.phone) nextFieldErrors.phone = "手机号已被注册";
      if (data.email) nextFieldErrors.email = "邮箱已被注册或格式不正确";
      if (Object.keys(nextFieldErrors).length) {
        setFieldErrors((prev) => ({ ...prev, ...nextFieldErrors }));
      }
      const msg = Object.values(nextFieldErrors)[0] || e?.message || "未知错误";
      setStatus("❌ " + msg);
    } finally {
      setBusy(false);
    }
  };

  const markTouched = (field) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
  };

  const errorText = (field) =>
    fieldErrors[field] ? <div className="mt-1 text-xs font-bold text-red-500">{fieldErrors[field]}</div> : null;

  const switchMode = (nextMode) => {
    setMode(nextMode);
    setPassword("");
    setOtpCode("");
    setNewPassword("");
    setNewPassword2("");
  };

  return (
    <div className="min-h-screen flex flex-col bg-gray-50">
      <Header title={isRegister ? "注册" : isResetConfirm || isResetRequest ? "找回密码" : "登录"} />
      <main className="flex-1 p-4 max-w-sm mx-auto w-full flex flex-col justify-center">
        <div className="bg-white rounded-2xl border border-gray-200 shadow-sm p-6">
          <div className="space-y-4">
            {isRegister ? (
              <>
                <input
                  className={boxClass}
                  placeholder="用户名"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  onBlur={() => markTouched("username")}
                  autoComplete="username"
                />
                {errorText("username")}
                <input
                  className={boxClass}
                  placeholder="手机"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onBlur={() => markTouched("phone")}
                  autoComplete="tel"
                />
                {errorText("phone")}
                <input
                  className={boxClass}
                  placeholder="邮箱（找回密码的依据）"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => markTouched("email")}
                  autoComplete="email"
                />
                {errorText("email")}
                <input
                  className={boxClass}
                  placeholder="密码（至少 8 位）"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onBlur={() => markTouched("password")}
                  autoComplete="new-password"
                />
                {errorText("password")}
                <input
                  className={boxClass}
                  placeholder="再输一次密码"
                  type="password"
                  value={password2}
                  onChange={(e) => setPassword2(e.target.value)}
                  onBlur={() => markTouched("password2")}
                  autoComplete="new-password"
                />
                {errorText("password2")}
              </>
            ) : isResetConfirm ? (
              <>
                <input
                  className={boxClass}
                  placeholder="邮箱验证码"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value)}
                  onBlur={() => markTouched("otpCode")}
                  autoComplete="one-time-code"
                />
                {errorText("otpCode")}
                <input
                  className={boxClass}
                  placeholder="新密码（至少 8 位）"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  onBlur={() => markTouched("newPassword")}
                  autoComplete="new-password"
                />
                {errorText("newPassword")}
                <input
                  className={boxClass}
                  placeholder="再输一次新密码"
                  type="password"
                  value={newPassword2}
                  onChange={(e) => setNewPassword2(e.target.value)}
                  onBlur={() => markTouched("newPassword2")}
                  autoComplete="new-password"
                />
                {errorText("newPassword2")}
              </>
            ) : (
              <>
                <input
                  className={boxClass}
                  placeholder="用户名/手机/邮箱"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  onBlur={() => markTouched("account")}
                  autoComplete="username"
                />
                {errorText("account")}
                {!isResetRequest && (
                  <>
                    <input
                      className={boxClass}
                      placeholder="密码（至少 8 位）"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onBlur={() => markTouched("password")}
                      autoComplete="current-password"
                    />
                    {errorText("password")}
                  </>
                )}
              </>
            )}

            {!isRegister && !isResetRequest && !isResetConfirm && (
              <button
                className="w-full text-right text-xs font-bold text-blue-600 hover:text-blue-700"
                onClick={() => switchMode("resetRequest")}
                disabled={busy}
              >
                忘记密码？
              </button>
            )}

            {isResetConfirm && (
              <button
                className="w-full text-right text-xs font-bold text-blue-600 hover:text-blue-700"
                onClick={() => switchMode("resetRequest")}
                disabled={busy}
              >
                重新发送验证码
              </button>
            )}

            {isResetRequest && (
              <div className="text-xs leading-5 text-gray-500">
                输入用户名、手机或邮箱，验证码会发送到注册时填写的邮箱。
              </div>
            )}

            {isRegister && (
              <div className="text-xs leading-5 text-gray-500">
                邮箱注册时不验证，但以后找回密码会用到，请填写可接收邮件的邮箱。
              </div>
            )}

            {isResetConfirm && (
              <div className="text-xs leading-5 text-gray-500">
                验证通过后会直接修改密码，并保持当前账户登录。
              </div>
            )}

            <Button
              className="w-full py-3 rounded-2xl"
              onClick={handleSubmit}
              disabled={!canSubmit || busy}
            >
              {busy
                ? "处理中..."
                : isRegister
                  ? "注册并登录"
                  : isResetRequest
                    ? "发送验证码"
                    : isResetConfirm
                      ? "修改密码"
                      : "登录"}
            </Button>

            <button
              className="w-full bg-white rounded-2xl border border-gray-200 shadow-sm px-4 py-3 text-sm text-gray-600 hover:bg-gray-50 transition"
              onClick={() => switchMode(isRegister || isResetRequest || isResetConfirm ? "login" : "register")}
              disabled={busy}
            >
              {isRegister || isResetRequest || isResetConfirm
                ? "已有账号？切换到登录"
                : "没有账号？切换到注册"}
            </button>

            {status && (
              <div
                className={`text-center text-sm font-bold ${
                  status.startsWith("❌") ? "text-red-500" : "text-green-600"
                }`}
              >
                {status}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
