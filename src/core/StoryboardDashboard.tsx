import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Header } from "../components/Header";
import { AccountModal } from "../components/AccountModal";
import { StoryboardCore } from "./StoryboardCore";
import { StoryboardErrorBoundary } from "./components/StoryboardErrorBoundary";
import { useAuth } from "../context/AuthContext";
import { useUI } from "../context/UIContext";
import { getApiBase } from "../utils/apiBase";
import { handleUnauthorizedStatus } from "../utils/authSession";

const API_BASE = getApiBase();

type AccountTab = "profile" | "password" | "apikey";
type DashboardMode = "configurar" | "editor";

type StoryboardDashboardProps = {
  mode?: DashboardMode;
  onStoryboardGenerated?: (projectId: string) => void;
};

function isTypingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (!element) return false;
  if (element.isContentEditable) return true;

  const tagName = element.tagName.toLowerCase();
  if (tagName === "input" || tagName === "textarea" || tagName === "select") return true;

  const role = element.getAttribute("role");
  if (role === "textbox" || role === "combobox") return true;

  return false;
}

export function StoryboardDashboard({
  mode = "editor",
  onStoryboardGenerated,
}: StoryboardDashboardProps) {
  const navigate = useNavigate();
  const { user, updateUser } = useAuth();
  const { toast, confirm } = useUI();
  const [isAccountOpen, setIsAccountOpen] = useState(false);
  const [accountInitialTab, setAccountInitialTab] = useState<AccountTab>("profile");
  const [hasApiKey, setHasApiKey] = useState(false);
  const [hasTogetherApiKey, setHasTogetherApiKey] = useState(false);
  const [hasOpenAIApiKey, setHasOpenAIApiKey] = useState(false);
  const [canGenerateText, setCanGenerateText] = useState(false);
  const [canGenerateImagesNoRefs, setCanGenerateImagesNoRefs] = useState(false);
  const [canGenerateImagesWithRefs, setCanGenerateImagesWithRefs] = useState(false);
  const [isCheckingApiKey, setIsCheckingApiKey] = useState(true);

  const refreshUserState = async () => {
    try {
      setIsCheckingApiKey(true);
      const token = localStorage.getItem("token");
      const res = await fetch(`${API_BASE}/me`, {
        headers: {
          Authorization: `Bearer ${token || ""}`,
        },
      });
      if (!res.ok) {
        if (handleUnauthorizedStatus(res.status)) {
          return;
        }
        setHasApiKey(false);
        setHasTogetherApiKey(false);
        setHasOpenAIApiKey(false);
        setCanGenerateText(false);
        setCanGenerateImagesNoRefs(false);
        setCanGenerateImagesWithRefs(false);
        return;
      }
      const data = await res.json().catch(() => ({}));
      console.debug("[apiKeysStatus][raw:/me]", {
        status: res.status,
        payload: data,
      });
      const hasGoogleFromMe = !!data?.hasGoogleApiKey;
      const hasTogetherFromMe = !!data?.hasTogetherApiKey;
      const hasOpenAIFromMe = !!data?.hasOpenAIApiKey;
      const nextCanGenerateTextFromMe = hasGoogleFromMe || hasOpenAIFromMe;
      const nextCanGenerateImagesNoRefsFromMe = hasGoogleFromMe || hasTogetherFromMe;
      const nextCanGenerateImagesWithRefsFromMe = hasGoogleFromMe;

      console.debug("[apiKeysStatus][shapeCheck:/me]", {
        hasGoogleApiKey: data?.hasGoogleApiKey,
        hasTogetherApiKey: data?.hasTogetherApiKey,
        hasOpenAIApiKey: data?.hasOpenAIApiKey,
        computed: {
          hasGoogle: hasGoogleFromMe,
          hasTogether: hasTogetherFromMe,
          hasOpenAI: hasOpenAIFromMe,
          canGenerateText: nextCanGenerateTextFromMe,
          canGenerateImagesNoRefs: nextCanGenerateImagesNoRefsFromMe,
          canGenerateImagesWithRefs: nextCanGenerateImagesWithRefsFromMe,
        },
      });

      console.debug("[apiKeysStatus][from:/me]", {
        hasGoogle: hasGoogleFromMe,
        hasTogether: hasTogetherFromMe,
        hasOpenAI: hasOpenAIFromMe,
        canGenerateText: nextCanGenerateTextFromMe,
        canGenerateImagesNoRefs: nextCanGenerateImagesNoRefsFromMe,
        canGenerateImagesWithRefs: nextCanGenerateImagesWithRefsFromMe,
      });

      // /user/api-keys/status eh a fonte de verdade das capabilities.
      // /me fica apenas como fallback se o endpoint novo falhar.
      updateUser({
        id: data?.id,
        email: data?.email,
        firstName: data?.firstName ?? null,
        lastName: data?.lastName ?? null,
        instagram: data?.instagram ?? null,
        avatarUrl: data?.avatarUrl ?? null,
        name: data?.name,
        role: data?.role,
        status: data?.status,
        plan: data?.plan,
        expiresAt: data?.expiresAt ?? null,
      });
      try {
        await loadApiKeysStatus();
      } catch {
        // fallback: usa /me quando /user/api-keys/status estiver indisponivel.
        setHasApiKey(hasGoogleFromMe);
        setHasTogetherApiKey(hasTogetherFromMe);
        setHasOpenAIApiKey(hasOpenAIFromMe);
        setCanGenerateText(nextCanGenerateTextFromMe);
        setCanGenerateImagesNoRefs(nextCanGenerateImagesNoRefsFromMe);
        setCanGenerateImagesWithRefs(nextCanGenerateImagesWithRefsFromMe);
        updateUser({
          hasGoogleApiKey: hasGoogleFromMe,
          hasTogetherApiKey: hasTogetherFromMe,
          hasOpenAIApiKey: hasOpenAIFromMe,
          openaiModel:
            typeof data?.openaiModel === "string" ? data.openaiModel : "gpt-4o-mini",
        });
      }
    } catch {
      setHasApiKey(false);
      setHasTogetherApiKey(false);
      setHasOpenAIApiKey(false);
      setCanGenerateText(false);
      setCanGenerateImagesNoRefs(false);
      setCanGenerateImagesWithRefs(false);
    } finally {
      setIsCheckingApiKey(false);
    }
  };

  useEffect(() => {
    void refreshUserState();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key.toLowerCase() !== "h") return;
      if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;

      event.preventDefault();
      navigate("/app");
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [navigate]);

  const openAccount = (tab: AccountTab = "profile") => {
    setAccountInitialTab(tab);
    setIsAccountOpen(true);
  };

  const loadApiKeysStatus = async () => {
    const token = localStorage.getItem("token");
    let res = await fetch(`${API_BASE}/user/api-keys/status`, {
      headers: {
        Authorization: `Bearer ${token || ""}`,
      },
    });

    if (res.status === 404) {
      // fallback para backend antigo (somente Google)
      const legacyRes = await fetch(`${API_BASE}/user/api-key`, {
        headers: {
          Authorization: `Bearer ${token || ""}`,
        },
      });
      const legacyData = await legacyRes.json().catch(() => ({}));
      console.debug("[apiKeysStatus][raw:/user/api-key][legacy-fallback]", {
        status: legacyRes.status,
        payload: legacyData,
      });
      if (!legacyRes.ok) {
        if (handleUnauthorizedStatus(legacyRes.status)) {
          throw new Error("Sessão expirada. Faça login novamente.");
        }
        throw new Error("Backend sem rota /user/api-keys/status. Atualize a API.");
      }

      const hasGoogle = !!legacyData?.hasGoogleApiKey;
      const nextCanGenerateText = hasGoogle;
      const nextCanGenerateImagesNoRefs = hasGoogle;
      const nextCanGenerateImagesWithRefs = hasGoogle;
      setHasApiKey(hasGoogle);
      setHasTogetherApiKey(false);
      setHasOpenAIApiKey(false);
      setCanGenerateText(nextCanGenerateText);
      setCanGenerateImagesNoRefs(nextCanGenerateImagesNoRefs);
      setCanGenerateImagesWithRefs(nextCanGenerateImagesWithRefs);
      updateUser({
        hasGoogleApiKey: hasGoogle,
        hasTogetherApiKey: false,
        hasOpenAIApiKey: false,
        openaiModel: "gpt-4o-mini",
      });

      return {
        hasGoogleApiKey: hasGoogle,
        hasTogetherApiKey: false,
        hasOpenAIApiKey: false,
        maskedGoogleApiKey:
          typeof legacyData?.maskedApiKey === "string" ? legacyData.maskedApiKey : null,
        maskedTogetherApiKey: null,
        maskedOpenAIApiKey: null,
        openaiModel: "gpt-4o-mini",
      };
    }

    const data = await res.json().catch(() => ({}));
    console.debug("[apiKeysStatus][raw:/user/api-keys/status]", {
      status: res.status,
      payload: data,
    });
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao carregar status das chaves.";
      throw new Error(msg);
    }

    const hasGoogle = !!(data?.providers?.google?.configured ?? data?.google?.configured ?? data?.hasGoogleApiKey);
    const hasTogether = !!(data?.providers?.together?.configured ?? data?.together?.configured ?? data?.hasTogetherApiKey);
    const hasOpenAI = !!(data?.providers?.openai?.configured ?? data?.openai?.configured ?? data?.hasOpenAIApiKey);
    const nextCanGenerateText = !!(
      data?.capabilities?.canGenerateText ??
      data?.canGenerateText ??
      (hasGoogle || hasOpenAI)
    );
    const nextCanGenerateImagesNoRefs = !!(
      data?.capabilities?.canGenerateImagesNoRefs ??
      data?.canGenerateImagesNoRefs ??
      (hasGoogle || hasTogether)
    );
    const nextCanGenerateImagesWithRefs = !!(
      data?.capabilities?.canGenerateImagesWithRefs ??
      data?.canGenerateImagesWithRefs ??
      hasGoogle
    );

    const shapeCheck = {
      providersGoogleConfigured: data?.providers?.google?.configured,
      providersTogetherConfigured: data?.providers?.together?.configured,
      providersOpenAIConfigured: data?.providers?.openai?.configured,
      googleConfigured: data?.google?.configured,
      togetherConfigured: data?.together?.configured,
      openaiConfigured: data?.openai?.configured,
      hasGoogleApiKey: data?.hasGoogleApiKey,
      hasTogetherApiKey: data?.hasTogetherApiKey,
      hasOpenAIApiKey: data?.hasOpenAIApiKey,
      capabilitiesCanGenerateText: data?.capabilities?.canGenerateText,
      capabilitiesCanGenerateImagesNoRefs: data?.capabilities?.canGenerateImagesNoRefs,
      capabilitiesCanGenerateImagesWithRefs: data?.capabilities?.canGenerateImagesWithRefs,
      canGenerateText: data?.canGenerateText,
      canGenerateImagesNoRefs: data?.canGenerateImagesNoRefs,
      canGenerateImagesWithRefs: data?.canGenerateImagesWithRefs,
    };
    const undefinedKeys = Object.entries(shapeCheck)
      .filter(([, value]) => value === undefined)
      .map(([key]) => key);
    const criticalShape = {
      hasGoogle: data?.providers?.google?.configured ?? data?.google?.configured ?? data?.hasGoogleApiKey,
      hasTogether:
        data?.providers?.together?.configured ??
        data?.together?.configured ??
        data?.hasTogetherApiKey,
      hasOpenAI: data?.providers?.openai?.configured ?? data?.openai?.configured ?? data?.hasOpenAIApiKey,
      canGenerateText: data?.capabilities?.canGenerateText ?? data?.canGenerateText,
      canGenerateImagesNoRefs:
        data?.capabilities?.canGenerateImagesNoRefs ?? data?.canGenerateImagesNoRefs,
    };
    const undefinedCriticalKeys = Object.entries(criticalShape)
      .filter(([, value]) => value === undefined)
      .map(([key]) => key);
    // Hipotese para confirmar via logs: se campos criticos vierem undefined por divergencia de shape,
    // canGenerateText/canGenerateImagesNoRefs podem cair para false e acionar CTA indevido.
    console.debug("[apiKeysStatus][shapeCheck:/user/api-keys/status]", {
      shapeCheck,
      undefinedKeys,
      criticalShape,
      undefinedCriticalKeys,
      computed: {
        hasGoogle,
        hasTogether,
        hasOpenAI,
        canGenerateText: nextCanGenerateText,
        canGenerateImagesNoRefs: nextCanGenerateImagesNoRefs,
        canGenerateImagesWithRefs: nextCanGenerateImagesWithRefs,
      },
    });

    const maskedGoogle =
      typeof data?.providers?.google?.maskedKey === "string"
        ? data.providers.google.maskedKey
        : typeof data?.google?.maskedKey === "string"
        ? data.google.maskedKey
        : typeof data?.maskedGoogleApiKey === "string"
        ? data.maskedGoogleApiKey
        : null;
    const maskedTogether =
      typeof data?.providers?.together?.maskedKey === "string"
        ? data.providers.together.maskedKey
        : typeof data?.together?.maskedKey === "string"
        ? data.together.maskedKey
        : typeof data?.maskedTogetherApiKey === "string"
        ? data.maskedTogetherApiKey
        : null;
    const maskedOpenAI =
      typeof data?.providers?.openai?.maskedKey === "string"
        ? data.providers.openai.maskedKey
        : typeof data?.openai?.maskedKey === "string"
        ? data.openai.maskedKey
        : typeof data?.maskedOpenAIApiKey === "string"
        ? data.maskedOpenAIApiKey
        : null;
    const openaiModel =
      typeof data?.providers?.openai?.model === "string"
        ? data.providers.openai.model
        : typeof data?.openai?.model === "string"
        ? data.openai.model
        : typeof data?.openaiModel === "string"
        ? data.openaiModel
        : "gpt-4o-mini";

    console.debug("[apiKeysStatus][from:/user/api-keys/status]", {
      hasGoogle,
      hasTogether,
      hasOpenAI,
      canGenerateText: nextCanGenerateText,
      canGenerateImagesNoRefs: nextCanGenerateImagesNoRefs,
      canGenerateImagesWithRefs: nextCanGenerateImagesWithRefs,
    });

    setHasApiKey(hasGoogle);
    setHasTogetherApiKey(hasTogether);
    setHasOpenAIApiKey(hasOpenAI);
    setCanGenerateText(nextCanGenerateText);
    setCanGenerateImagesNoRefs(nextCanGenerateImagesNoRefs);
    setCanGenerateImagesWithRefs(nextCanGenerateImagesWithRefs);
    updateUser({
      hasGoogleApiKey: hasGoogle,
      hasTogetherApiKey: hasTogether,
      hasOpenAIApiKey: hasOpenAI,
      openaiModel,
    });

    return {
      hasGoogleApiKey: hasGoogle,
      hasTogetherApiKey: hasTogether,
      hasOpenAIApiKey: hasOpenAI,
      maskedGoogleApiKey: maskedGoogle,
      maskedTogetherApiKey: maskedTogether,
      maskedOpenAIApiKey: maskedOpenAI,
      openaiModel,
    };
  };

  const saveKey = async (key: string) => {
    const token = localStorage.getItem("token");
    const body = JSON.stringify({ apiKey: key });
    let res = await fetch(`${API_BASE}/user/api-keys/google`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token || ""}`,
      },
      body,
    });

    if (res.status === 404) {
      // fallback para backend antigo
      res = await fetch(`${API_BASE}/user/api-key`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token || ""}`,
        },
        body,
      });
    }

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao salvar API Key";
      throw new Error(msg);
    }
    setHasApiKey(true);
    setCanGenerateText(true);
    setCanGenerateImagesNoRefs(true);
    setCanGenerateImagesWithRefs(true);
    updateUser({ hasGoogleApiKey: true });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: "success", message: "API Key salva com sucesso." });
  };

  const removeKey = async () => {
    const confirmed = await confirm({
      title: "Excluir API Key?",
      description: "Essa ação remove a chave salva no servidor e interrompe novas gerações.",
      confirmLabel: "Excluir",
      cancelLabel: "Cancelar",
      danger: true,
    });

    if (!confirmed) {
      return false;
    }

    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/api-key`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token || ""}`,
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao excluir API Key";
      throw new Error(msg);
    }

    setHasApiKey(false);
    setCanGenerateText(hasOpenAIApiKey);
    setCanGenerateImagesNoRefs(hasTogetherApiKey);
    setCanGenerateImagesWithRefs(false);
    updateUser({ hasGoogleApiKey: false });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: "success", message: "API Key removida com sucesso." });
    return true;
  };

  const saveTogetherKey = async (key: string) => {
    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/api-keys/together`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token || ""}`,
      },
      body: JSON.stringify({ apiKey: key }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao salvar Together API Key";
      throw new Error(msg);
    }

    setHasTogetherApiKey(true);
    setCanGenerateImagesNoRefs(true);
    updateUser({ hasTogetherApiKey: true });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: "success", message: "Together API Key salva com sucesso." });
  };

  const removeTogetherKey = async () => {
    const confirmed = await confirm({
      title: "Excluir Together API Key?",
      description:
        "Essa ação remove a chave Together salva no servidor e desativa o modo econômico.",
      confirmLabel: "Excluir",
      cancelLabel: "Cancelar",
      danger: true,
    });

    if (!confirmed) {
      return false;
    }

    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/api-keys/together`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token || ""}`,
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao excluir Together API Key";
      throw new Error(msg);
    }

    setHasTogetherApiKey(false);
    setCanGenerateImagesNoRefs(hasApiKey);
    updateUser({ hasTogetherApiKey: false });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: "success", message: "Together API Key removida com sucesso." });
    return true;
  };

  const saveOpenAIKey = async (apiKey: string, model?: string) => {
    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/api-keys/openai`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token || ""}`,
      },
      body: JSON.stringify({ apiKey, model }),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      if (res.status === 404) {
        throw new Error("Backend sem rota /user/api-keys/openai. Atualize a API.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao salvar OpenAI API Key";
      throw new Error(msg);
    }

    setHasOpenAIApiKey(true);
    setCanGenerateText(true);
    updateUser({
      hasOpenAIApiKey: true,
      openaiModel:
        typeof data?.openaiModel === "string" ? data.openaiModel : model || "gpt-4o-mini",
    });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: "success", message: "OpenAI API Key salva com sucesso." });
  };

  const removeOpenAIKey = async () => {
    const confirmed = await confirm({
      title: "Excluir OpenAI API Key?",
      description:
        "Essa ação remove a chave OpenAI salva no servidor e a geração textual voltará para fallback Gemini.",
      confirmLabel: "Excluir",
      cancelLabel: "Cancelar",
      danger: true,
    });

    if (!confirmed) {
      return false;
    }

    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/api-keys/openai`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token || ""}`,
      },
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      if (res.status === 404) {
        throw new Error("Backend sem rota /user/api-keys/openai. Atualize a API.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao excluir OpenAI API Key";
      throw new Error(msg);
    }

    setHasOpenAIApiKey(false);
    setCanGenerateText(hasApiKey);
    updateUser({ hasOpenAIApiKey: false });
    void loadApiKeysStatus().catch(() => {});
    toast({ kind: "success", message: "OpenAI API Key removida com sucesso." });
    return true;
  };

  const saveProfile = async (payload: {
    firstName: string;
    lastName: string;
    instagram: string;
    avatarUrl: string | null;
  }) => {
    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/profile`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token || ""}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao salvar perfil";
      throw new Error(msg);
    }

    const updatedUser = data?.user || {};
    updateUser({
      firstName: updatedUser.firstName ?? null,
      lastName: updatedUser.lastName ?? null,
      instagram: updatedUser.instagram ?? null,
      avatarUrl: updatedUser.avatarUrl ?? null,
      name: updatedUser.name,
    });
    toast({ kind: "success", message: "Perfil atualizado com sucesso." });
  };

  const changePassword = async (payload: { currentPassword: string; newPassword: string }) => {
    const token = localStorage.getItem("token");
    const res = await fetch(`${API_BASE}/user/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token || ""}`,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (handleUnauthorizedStatus(res.status)) {
        throw new Error("Sessão expirada. Faça login novamente.");
      }
      const msg = (data && (data.error || data.message)) || "Falha ao alterar senha";
      throw new Error(msg);
    }

    toast({ kind: "success", message: "Senha alterada com sucesso." });
  };

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      {mode !== "editor" && (
        <Header
          onGoHub={() => navigate("/app")}
          onOpenAccount={() => openAccount("profile")}
          onOpenApiKeys={() => openAccount("apikey")}
        />
      )}

      <StoryboardErrorBoundary onReset={() => window.location.reload()}>
        <StoryboardCore
          pageMode={mode}
          onStoryboardGenerated={onStoryboardGenerated}
          onGoHub={() => navigate("/app")}
          onOpenSettings={() => openAccount("apikey")}
          onOpenAccount={() => openAccount("profile")}
          hasApiKey={hasApiKey}
          hasTogetherApiKey={hasTogetherApiKey}
          canGenerateText={canGenerateText}
          canGenerateImagesNoRefs={canGenerateImagesNoRefs}
          canGenerateImagesWithRefs={canGenerateImagesWithRefs}
          isCheckingApiKey={isCheckingApiKey}
        />
      </StoryboardErrorBoundary>

      <AccountModal
        isOpen={isAccountOpen}
        initialTab={accountInitialTab}
        profile={{
          email: user?.email || "",
          firstName: user?.firstName || "",
          lastName: user?.lastName || "",
          instagram: user?.instagram || "",
          avatarUrl: user?.avatarUrl || null,
        }}
        onClose={() => {
          setIsAccountOpen(false);
          void refreshUserState();
        }}
        canClose={true}
        onSaveProfile={saveProfile}
        onChangePassword={changePassword}
        onSaveKey={saveKey}
        onDeleteKey={removeKey}
        onLoadApiKeysStatus={loadApiKeysStatus}
        onSaveTogetherKey={saveTogetherKey}
        onDeleteTogetherKey={removeTogetherKey}
        onSaveOpenAIKey={saveOpenAIKey}
        onDeleteOpenAIKey={removeOpenAIKey}
      />
    </div>
  );
}
