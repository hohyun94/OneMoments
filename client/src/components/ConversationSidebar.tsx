import {
  BellOff,
  BookOpen,
  Bookmark,
  Contact,
  LogOut,
  Menu,
  MessageSquarePlus,
  PanelLeftClose,
  PhoneMissed,
  Pin,
  Search,
  ShieldAlert,
  Navigation,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useNavigate } from "react-router-dom";
import { useI18n } from "../i18n.tsx";
import { loadAliases, subscribeAliases } from "../lib/aliases.ts";
import { listBookmarks, removeBookmark, type BookmarkRecord } from "../lib/bookmarks.ts";
import { sortPinnedFirst } from "../lib/conversationPins.ts";
import { formatListTime } from "../lib/format.ts";
import { searchMessages, type SearchableMessage } from "../lib/search.ts";
import type { RealtimeStatus } from "../realtime.tsx";
import type { ConversationSummary } from "../types.ts";
import { AndroidAppMenuItem } from "./AndroidAppDownloadCard.tsx";
import { LanguageToggle } from "./LanguageToggle.tsx";
import { Avatar, Button, Dialog, cn } from "./ui.tsx";

export function ConversationSidebar({
  conversations,
  selectedId,
  displayName,
  deviceAlias,
  connection,
  isAdmin,
  onCollapseSidebar,
  onSelect,
  onSelectMessage,
  pinnedIds,
  onTogglePinConversation,
  onNewConversation,
  onOpenMoments,
  onOpenContacts,
  onOpenDevices,
  onOpenAdmin,
  onLogout,
}: {
  conversations: ConversationSummary[];
  selectedId: string | null;
  displayName: string;
  deviceAlias?: string | null;
  connection: RealtimeStatus;
  isAdmin: boolean;
  /** 데스크톱에서 대화 목록을 접는다. */
  onCollapseSidebar: () => void;
  onSelect: (conversationId: string) => void;
  onSelectMessage: (conversationId: string, messageId: string) => void;
  pinnedIds: string[];
  onTogglePinConversation: (conversationId: string) => void;
  onNewConversation: () => void;
  onOpenMoments: () => void;
  onOpenContacts: () => void;
  onOpenDevices: () => void;
  onOpenAdmin: () => void;
  onLogout: () => void;
}) {
  const navigate = useNavigate();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchableMessage[]>([]);
  const { t, locale } = useI18n();
  // 로컬 별명(이 기기에서만)과 저장한 메시지.
  const aliases = useSyncExternalStore(subscribeAliases, loadAliases);
  const [savedOpen, setSavedOpen] = useState(false);
  const [saved, setSaved] = useState<BookmarkRecord[]>([]);
  const [savedLoading, setSavedLoading] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  function openSavedMessages() {
    setSavedOpen(true);
    setSavedLoading(true);
    void listBookmarks().then((rows) => {
      setSaved(rows);
      setSavedLoading(false);
    });
  }

  function displayNameOf(conversation: ConversationSummary | undefined): string {
    if (!conversation) return t("sidebar.conversation");
    if (conversation.kind === "group") return conversation.name ?? t("sidebar.group");
    return (
      aliases[conversation.peer?.id ?? ""] ||
      conversation.peer?.username ||
      t("sidebar.deletedUser")
    );
  }

  useEffect(() => {
    const text = query.trim();
    if (text.length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchMessages(text, { limit: 30 }).then((rows) => {
        if (!cancelled) setResults(rows);
      });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  function conversationLabel(conversationId: string): string {
    return displayNameOf(conversations.find((item) => item.id === conversationId));
  }

  function closeMobileMenu() {
    setMobileMenuOpen(false);
  }

  function menuItems() {
    return (
      <>
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            openSavedMessages();
          }}
        >
          <Bookmark className="h-4 w-4" aria-hidden />
          {t("sidebar.saved.button")}
        </Button>
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            onOpenContacts();
          }}
        >
          <Contact className="h-4 w-4" aria-hidden />
          {t("nav.contacts")}
        </Button>
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            onOpenMoments();
          }}
        >
          <Sparkles className="h-4 w-4" aria-hidden />
          {t("nav.moments")}
        </Button>
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            navigate("/diary");
          }}
        >
          <BookOpen className="h-4 w-4" aria-hidden />
          {t("nav.diary")}
        </Button>
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            navigate("/live");
          }}
        >
          <Navigation className="h-4 w-4" aria-hidden />
          {t("live.nav")}
        </Button>
        {isAdmin ? (
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => {
              closeMobileMenu();
              onOpenAdmin();
            }}
          >
            <ShieldAlert className="h-4 w-4" aria-hidden />
            {t("nav.admin")}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            onOpenDevices();
          }}
        >
          <Smartphone className="h-4 w-4" aria-hidden />
          {t("nav.devices")}
        </Button>
        {isAdmin ? <AndroidAppMenuItem /> : null}
        <div className="flex items-center justify-between gap-2 px-1 py-2">
          <span className="text-xs text-zinc-500">{t("nav.language")}</span>
          <LanguageToggle />
        </div>
        <Button
          variant="ghost"
          className="w-full justify-start"
          onClick={() => {
            closeMobileMenu();
            onLogout();
          }}
        >
          <LogOut className="h-4 w-4" aria-hidden />
          {t("nav.logout")}
        </Button>
      </>
    );
  }

  return (
    <aside className="flex h-full w-full flex-col border-r border-zinc-200 bg-white md:w-80 md:shrink-0">
      <header className="border-b border-zinc-100 px-4 py-4">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-xs font-medium tracking-wide text-accent-600">OneMoments</p>
            <p className="truncate text-lg font-semibold text-zinc-900" title={deviceAlias ? `@${displayName} (${deviceAlias})` : `@${displayName}`}>
              @{displayName}
              {deviceAlias ? (
                <span className="text-sm font-normal text-zinc-500"> ({deviceAlias})</span>
              ) : null}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <span
              title={t(
                connection === "open"
                  ? "sidebar.connection.open"
                  : "sidebar.connection.connecting",
              )}
              className={cn(
                "h-2.5 w-2.5 rounded-full",
                connection === "open"
                  ? "bg-emerald-500"
                  : connection === "connecting"
                    ? "bg-amber-400"
                    : "bg-zinc-300",
              )}
            />
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 md:hidden"
              onClick={() => navigate("/live")}
              aria-label={t("live.nav")}
              title={t("live.nav")}
            >
              <Navigation className="h-4 w-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 md:hidden"
              onClick={() => setMobileMenuOpen(true)}
              aria-label={t("nav.menu")}
              title={t("nav.menu")}
            >
              <Menu className="h-4 w-4" aria-hidden />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="hidden h-8 w-8 md:inline-flex"
              onClick={onCollapseSidebar}
              aria-label={t("sidebar.collapse")}
              title={t("sidebar.collapse")}
            >
              <PanelLeftClose className="h-4 w-4" aria-hidden />
            </Button>
          </div>
        </div>
        <Button className="mt-4 w-full" onClick={onNewConversation}>
          <MessageSquarePlus className="h-4 w-4" aria-hidden />
          {t("sidebar.newConversation")}
        </Button>
      </header>

      <div className="border-b border-zinc-100 px-3 py-2">
        <div className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2">
          <Search className="h-4 w-4 shrink-0 text-zinc-400" aria-hidden />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("sidebar.search.placeholder")}
            aria-label={t("sidebar.search.label")}
            className="h-8 min-w-0 flex-1 bg-transparent text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="검색 지우기"
              className="rounded-md p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
        {query.trim().length >= 2 ? (
          <div className="mt-2 max-h-64 overflow-y-auto rounded-lg border border-zinc-200 bg-white">
            {results.length === 0 ? (
              <p className="px-3 py-3 text-xs leading-relaxed text-zinc-500">
                검색 결과가 없습니다. 이 기기에서 복호화된 메시지만 검색합니다.
              </p>
            ) : (
              results.map((result) => (
                <button
                  key={result.id}
                  type="button"
                  onClick={() => {
                    onSelectMessage(result.conversationId, result.id);
                    setQuery("");
                    setResults([]);
                  }}
                  className="block w-full border-b border-zinc-100 px-3 py-2 text-left last:border-0 hover:bg-zinc-50"
                >
                  <span className="block text-[11px] font-medium text-zinc-600">
                    {conversationLabel(result.conversationId)}
                  </span>
                  <span className="line-clamp-2 break-words text-xs text-zinc-500">
                    {result.text}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>

      <nav className="flex-1 overflow-y-auto px-2 py-2" aria-label="대화 목록">
        {conversations.length === 0 ? (
          <div className="px-3 py-10 text-center text-sm leading-relaxed text-zinc-500">
            {t("sidebar.empty.title")}
            <br />
            {t("sidebar.empty.hint")}
          </div>
        ) : (
          <ul className="space-y-1">
            {sortPinnedFirst(conversations, pinnedIds).map((conversation) => {
              const isGroup = conversation.kind === "group";
              const name = displayNameOf(conversation);
              const deleted = !isGroup && Boolean(conversation.peer?.deleted);
              const active = conversation.id === selectedId;
              const unread = conversation.unreadCount;
              const missedCalls = conversation.missedCallCount ?? 0;
              const pinned = pinnedIds.includes(conversation.id);
              return (
                <li key={conversation.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelect(conversation.id)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                      active ? "bg-accent-50" : "hover:bg-zinc-50",
                    )}
                  >
                    <Avatar
                      name={name}
                      userId={isGroup ? undefined : conversation.peer?.id}
                      avatarUpdatedAt={isGroup ? null : conversation.peer?.avatarUpdatedAt}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span
                          className={cn(
                            "truncate text-sm font-medium",
                            deleted ? "text-zinc-400" : "text-zinc-900",
                          )}
                        >
                          {name}
                        </span>
                        {conversation.favorite ? (
                          <Star
                            className="h-3 w-3 shrink-0 fill-amber-400 text-amber-500"
                            aria-label={t("sidebar.favorite")}
                          />
                        ) : null}
                        <span className="flex shrink-0 items-center gap-1.5">
                          {missedCalls > 0 ? (
                            <span
                              aria-label={t("sidebar.missedCalls", { count: missedCalls })}
                              title={t("sidebar.missedCalls", { count: missedCalls })}
                              className="flex h-5 items-center gap-0.5 rounded-full bg-red-600 px-1.5 text-[10px] font-semibold text-white"
                            >
                              <PhoneMissed className="h-3 w-3" aria-hidden />
                              {missedCalls > 99 ? "99+" : missedCalls}
                            </span>
                          ) : null}
                          {unread > 0 && !active ? (
                            <span
                              aria-label={t("sidebar.unread", { count: unread })}
                              className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent-600 px-1.5 text-[10px] font-semibold text-accent-contrast"
                            >
                              {unread > 99 ? "99+" : unread}
                            </span>
                          ) : null}
                          <span className="text-[11px] text-zinc-400">
                            {formatListTime(conversation.lastMessageAt, locale)}
                          </span>
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-xs text-zinc-500">
                        {conversation.muted ? (
                          <span title={t("sidebar.muted")}>
                            <BellOff className="h-3 w-3" aria-hidden />
                          </span>
                        ) : null}
                        {isGroup ? (
                          <Users className="h-3 w-3" aria-hidden />
                        ) : (
                          <ShieldCheck className="h-3 w-3" aria-hidden />
                        )}
                        {isGroup
                          ? t("sidebar.members", { count: conversation.memberCount })
                          : t("sidebar.direct")}
                        {!isGroup && conversation.blocked
                          ? ` · ${t(
                              conversation.blocked === "me"
                                ? "sidebar.blocked.me"
                                : "sidebar.blocked.peer",
                            )}`
                          : ""}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onTogglePinConversation(conversation.id)}
                    aria-label={pinned ? t("sidebar.unpin") : t("sidebar.pin")}
                    title={pinned ? t("sidebar.unpinTitle") : t("sidebar.pinTitle")}
                    className={cn(
                      "mr-1 shrink-0 rounded-md p-1 hover:bg-zinc-100",
                      pinned ? "text-accent-600" : "text-zinc-300 hover:text-zinc-600",
                    )}
                  >
                    <Pin className={cn("h-3.5 w-3.5", pinned && "fill-current")} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </nav>

      <footer className="hidden border-t border-zinc-100 p-2 md:block">
        {menuItems()}
      </footer>

      <Dialog
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        title={t("nav.menu")}
      >
        <div className="max-h-[70vh] space-y-1 overflow-y-auto">{menuItems()}</div>
      </Dialog>

      <Dialog
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        title={t("sidebar.saved.button")}
      >
        <p className="text-xs text-zinc-500">{t("sidebar.saved.description")}</p>
        {savedLoading ? (
          <p className="mt-4 text-sm text-zinc-500">{t("sidebar.saved.loading")}</p>
        ) : saved.length === 0 ? (
          <p className="mt-4 text-sm leading-relaxed text-zinc-500">
            {t("sidebar.saved.empty")}
          </p>
        ) : (
          <ul className="mt-3 max-h-80 divide-y divide-zinc-100 overflow-y-auto">
            {saved.map((row) => (
              <li key={row.messageId} className="flex items-start gap-2 py-2">
                <button
                  type="button"
                  onClick={() => {
                    setSavedOpen(false);
                    onSelectMessage(row.conversationId, row.messageId);
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <span className="block text-[11px] text-zinc-500">
                    {conversationLabel(row.conversationId)} · {formatListTime(row.createdAt, locale)}
                  </span>
                  <span className="line-clamp-2 block break-words text-xs text-zinc-700">
                    {row.text || t("sidebar.saved.attachment")}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={t("sidebar.saved.remove")}
                  title={t("sidebar.saved.remove")}
                  onClick={() => {
                    void removeBookmark(row.messageId).then(() => {
                      setSaved((rows) =>
                        rows.filter((item) => item.messageId !== row.messageId),
                      );
                    });
                  }}
                  className="shrink-0 rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </aside>
  );
}