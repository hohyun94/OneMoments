import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MessagesSquare, PanelLeftOpen, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { ChatView } from "../components/ChatView.tsx";
import { ConversationSidebar } from "../components/ConversationSidebar.tsx";
import { NewConversationDialog } from "../components/NewConversationDialog.tsx";
import { Button, Spinner, cn } from "../components/ui.tsx";
import { useI18n } from "../i18n.tsx";
import { api } from "../lib/api.ts";
import { loadPinnedConversations, togglePinnedConversation } from "../lib/conversationPins.ts";
import { loadSidebarCollapsed, saveSidebarCollapsed } from "../lib/sidebarLayout.ts";
import { useRealtime } from "../realtime.tsx";
import { useSession } from "../session.tsx";
import type { ConversationSummary } from "../types.ts";

export function ChatPage() {
  const { session, identity, logout, deviceAlias } = useSession();
  const navigate = useNavigate();
  const { conversationId } = useParams();
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  useEffect(() => {
    if (!session) {
      setPinnedIds([]);
      setSidebarCollapsed(false);
      return;
    }
    setPinnedIds(loadPinnedConversations(session.user.id));
    setSidebarCollapsed(loadSidebarCollapsed(session.user.id));
  }, [session]);

  function toggleSidebar() {
    if (!session) return;
    setSidebarCollapsed(saveSidebarCollapsed(session.user.id, !sidebarCollapsed));
  }

  function togglePin(id: string) {
    if (!session) return;
    setPinnedIds(togglePinnedConversation(session.user.id, id));
  }

  const conversationsQuery = useQuery({
    queryKey: ["conversations"],
    queryFn: () =>
      api<{ conversations: ConversationSummary[] }>("/api/conversations").then(
        (response) => response.conversations,
      ),
    enabled: Boolean(session),
    refetchInterval: 30_000,
  });

  const conversations = conversationsQuery.data ?? [];
  const selected = conversations.find((item) => item.id === conversationId) ?? null;

  // 딥링크(/c/:id)로 바로 들어왔는데 캐시가 비어 있으면 한 번 새로고침한다.
  const deepLinkRetryRef = useRef(0);
  useEffect(() => {
    if (!conversationId || !conversationsQuery.data) return;
    if (conversationsQuery.data.some((item) => item.id === conversationId)) return;
    if (conversationsQuery.isFetching || deepLinkRetryRef.current >= 2) return;
    deepLinkRetryRef.current += 1;
    void conversationsQuery.refetch();
  }, [conversationId, conversationsQuery]);

  if (!session || !identity) return null;

  return (
    <>
      <ChatShell
        username={session.user.username}
        deviceAlias={deviceAlias}
        currentUserId={session.user.id}
        identity={identity}
        conversations={conversations}
        selected={selected}
        loading={conversationsQuery.isLoading}
        isAdmin={session.user.isAdmin === true}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        onSelect={(id) => navigate(`/c/${id}`)}
        onSelectMessage={(id, messageId) => navigate(`/c/${id}?anchor=${messageId}`)}
        pinnedIds={pinnedIds}
        onTogglePinConversation={togglePin}
        onBack={() => navigate("/")}
        onNewConversation={() => setDialogOpen(true)}
        onOpenMoments={() => navigate("/moments")}
        onOpenContacts={() => navigate("/contacts")}
        onOpenDevices={() => navigate("/devices")}
        onOpenAdmin={() => navigate("/admin")}
        onLogout={() => {
          void logout().then(() => navigate("/"));
        }}
      />
      <NewConversationDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onCreated={(id) => {
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          navigate(`/c/${id}`);
        }}
      />
    </>
  );
}

function ChatShell({
  username,
  currentUserId,
  identity,
  conversations,
  selected,
  loading,
  isAdmin,
  deviceAlias,
  sidebarCollapsed,
  onToggleSidebar,
  onSelect,
  onSelectMessage,
  pinnedIds,
  onTogglePinConversation,
  onBack,
  onNewConversation,
  onOpenMoments,
  onOpenContacts,
  onOpenDevices,
  onOpenAdmin,
  onLogout,
}: {
  username: string;
  deviceAlias: string | null;
  currentUserId: string;
  identity: NonNullable<ReturnType<typeof useSession>["identity"]>;
  conversations: ConversationSummary[];
  selected: ConversationSummary | null;
  loading: boolean;
  isAdmin: boolean;
  /** 데스크톱에서 좌측 대화 목록이 접혔는지. 기기 로컬에 저장된다. */
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onSelect: (id: string) => void;
  onSelectMessage: (id: string, messageId: string) => void;
  pinnedIds: string[];
  onTogglePinConversation: (id: string) => void;
  onBack: () => void;
  onNewConversation: () => void;
  onOpenMoments: () => void;
  onOpenContacts: () => void;
  onOpenDevices: () => void;
  onOpenAdmin: () => void;
  onLogout: () => void;
}) {
  const { status } = useRealtime();
  const { t } = useI18n();
  const selectedId = selected?.id ?? null;

  return (
    <div className="flex h-dvh overflow-hidden bg-white">
      {sidebarCollapsed ? (
        <div className="hidden h-full w-12 shrink-0 flex-col items-center border-r border-zinc-200 bg-white py-3 md:flex">
          <Button
            variant="ghost"
            size="icon"
            onClick={onToggleSidebar}
            aria-label={t("sidebar.expand")}
            title={t("sidebar.expand")}
          >
            <PanelLeftOpen className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      ) : null}
      <div
        className={cn(
          "h-full w-full md:shrink-0",
          sidebarCollapsed ? "md:hidden" : "md:block md:w-80",
          selectedId ? "hidden" : "block",
        )}
      >
        <ConversationSidebar
          conversations={conversations}
          selectedId={selectedId}
          displayName={username}
          deviceAlias={deviceAlias}
          connection={status}
          isAdmin={isAdmin}
          onCollapseSidebar={onToggleSidebar}
          onSelect={onSelect}
          onSelectMessage={onSelectMessage}
          pinnedIds={pinnedIds}
          onTogglePinConversation={onTogglePinConversation}
          onNewConversation={onNewConversation}
          onOpenMoments={onOpenMoments}
          onOpenContacts={onOpenContacts}
          onOpenDevices={onOpenDevices}
          onOpenAdmin={onOpenAdmin}
          onLogout={onLogout}
        />
      </div>

      <main
        className={cn(
          "h-full min-w-0 flex-1",
          selectedId ? "block" : "hidden md:block",
        )}
      >
        {selected ? (
          <ChatView
            conversation={selected}
            identity={identity}
            currentUserId={currentUserId}
            currentUsername={username}
            onBack={onBack}
            onLeft={onBack}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 text-center">
            {loading ? (
              <Spinner className="h-6 w-6 text-accent-600" />
            ) : (
              <>
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-50 text-accent-600">
                  <MessagesSquare className="h-7 w-7" aria-hidden />
                </span>
                <div>
                  <p className="text-base font-medium text-zinc-900">
                    {t("chat.empty.select")}
                  </p>
                </div>
                <Button onClick={onNewConversation}>
                  <Plus className="h-4 w-4" aria-hidden />
                  {t("chat.empty.new")}
                </Button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
