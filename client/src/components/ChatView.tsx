import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  Bell,
  BellOff,
  Clock,
  EyeOff,
  History,
  MoreHorizontal,
  Images,
  Link2,
  MapPin,
  Mic,
  Pencil,
  Paperclip,
  Plus,
  Phone,
  Pin,
  Reply,
  Radio,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Trash2,
  UserPlus,
  Video,
  X,
} from "lucide-react";
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type TouchEvent,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

import { ApiError, api } from "../lib/api.ts";
import {
  AttachmentError,
  MAX_ATTACHMENT_BYTES,
  commitSenderKeyMessage,
  encryptAttachment,
  encodeAttachmentPayload,
  encryptMessage,
  prepareSenderKeyMessage,
  rememberHistoryKey,
  type PreparedSenderKeyMessage,
  type StoredIdentity,
} from "../lib/crypto/index.ts";
import { formatBytes, formatClock, formatDayLabel, formatRelativeTime } from "../lib/format.ts";
import { applyMention, mentionQueryAtCursor } from "../lib/mentions.ts";
import {
  MAX_VOICE_SECONDS,
  formatDuration,
  pickVoiceMimeType,
  voiceFileName,
} from "../lib/voice.ts";
import { computeWaveform } from "../lib/waveform.ts";
import { autoDeleteLabel } from "../lib/autoDelete.ts";
import { removeIndexedMessages } from "../lib/search.ts";
import { describeReads, readersFor } from "../lib/readReceipts.ts";
import { isViewOnceLocked } from "../lib/viewOnce.ts";
import { loadDraft, saveDraft } from "../lib/drafts.ts";
import { searchMessages, type SearchableMessage } from "../lib/search.ts";
import { loadAliases, saveAlias, subscribeAliases } from "../lib/aliases.ts";
import {
  autoLocationOnChatStartEnabled,
} from "../lib/autoLocation.ts";
import {
  enqueueOutgoing,
  listOutgoing,
  markOutgoingAttempt,
  removeOutgoing,
  type OutgoingMessage,
} from "../lib/outbox.ts";
import {
  encodeLinkMessage,
  extractFirstUrl,
  previewHost,
  type LinkPreviewMeta,
} from "../lib/linkPreviewMessage.ts";
import { uploadAttachment } from "../lib/upload.ts";
import { useI18n } from "../i18n.tsx";
import { useRealtime } from "../realtime.tsx";
import { useSession } from "../session.tsx";
import { useCall } from "../calls.tsx";
import type {
  ActiveDevice,
  CallTarget,
  ConversationSummary,
  Device,
  MessagePage,
  MessageView,
  ReactionSummary,
  ReadReceipt,
} from "../types.ts";
import { Alert, Avatar, Button, Dialog, Spinner, Textarea, cn } from "./ui.tsx";
import {
  MessageBubble,
  decryptMessageText,
  deleteDecryptedMessageCache,
} from "./MessageBubble.tsx";
import { GroupMembersDialog } from "./GroupMembersDialog.tsx";
import { CallHistoryDialog } from "./CallHistoryDialog.tsx";
import { GroupSettingsDialog } from "./GroupSettingsDialog.tsx";
import { AutoDeleteDialog } from "./AutoDeleteDialog.tsx";
import { computeSafetyNumber, type SafetyNumber } from "../lib/safety.ts";
import { platformLabel, currentPlatform } from "../lib/device.ts";
import { requestHistorySync } from "../lib/historyShare.ts";
import {
  ATTACHMENT_NAME_MAX,
  isTemporaryFileName,
  suggestedAttachmentName,
} from "../lib/attachmentName.ts";
import { recoveredAtFor } from "../lib/recovery.ts";
import {
  fetchLiveShares,
  findActiveIncomingShare,
  LIVE_SHARE_FRESH_MS,
} from "../lib/liveLocation.ts";
import { requestCurrentLocation } from "../lib/geolocation.ts";
import {
  encodeLocationPayload,
  type LocationPayload,
} from "../lib/location.ts";
import { MediaGalleryDialog } from "./MediaGalleryDialog.tsx";
import { LocationShareDialog } from "./LocationShareDialog.tsx";

interface PendingMessage {
  clientMessageId: string;
  plaintext: string;
  kind?: "text" | "reaction" | "edit";
  targetMessageId?: string;
  /** 한 번 보기(수신자 열람 시 서버에서 삭제). */
  viewOnce?: boolean;
}

interface PendingAttachment {
  id: string;
  file: File;
  name: string;
  /** 음성 메시지 길이(초). */
  durationSeconds?: number;
  /** 음성 파형(0~100). 송신자가 녹음 직후 한 번 계산한다. */
  waveform?: number[];
}

/** 한 번에 첨부할 수 있는 파일 수(파일마다 별도 메시지로 전송). */
const MAX_ATTACHMENT_COUNT = 5;

/** 전송 중인 첨부(진행률·취소·재시도). */
interface UploadItem {
  id: string;
  name: string;
  size: number;
  file: File;
  durationSeconds?: number;
  waveform?: number[];
  /** 첫 파일에 붙일 캡션. 재시도해도 유지된다. */
  caption: string;
  phase: "encrypting" | "uploading" | "failed" | "cancelled";
  percent: number;
  error?: string;
  controller: AbortController | null;
}

function prependMessage(
  queryClient: ReturnType<typeof useQueryClient>,
  conversationId: string,
  message: MessageView,
): void {
  queryClient.setQueryData<InfiniteData<MessagePage>>(
    ["messages", conversationId],
    (data) => {
      if (!data) return data;
      if (data.pages.some((page) => page.messages.some((item) => item.id === message.id))) {
        return data;
      }
      const first = data.pages[0];
      if (!first) return data;
      const pages = [...data.pages];
      pages[0] = { ...first, messages: [message, ...first.messages] };
      return { ...data, pages };
    },
  );
}

async function geolocationAlreadyGranted(): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.permissions?.query) return false;
  try {
    const status = await navigator.permissions.query({
      name: "geolocation" as PermissionName,
    });
    return status.state === "granted";
  } catch {
    return false;
  }
}

export function ChatView({
  conversation,
  identity,
  currentUserId,
  currentUsername,
  onBack,
  onLeft,
}: {
  conversation: ConversationSummary;
  identity: StoredIdentity;
  currentUserId: string;
  currentUsername: string;
  onBack: () => void;
  onLeft: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { status: connection, sendTyping, typingUsers, onlineUsers } = useRealtime();
  const { t, locale } = useI18n();
  const { mapTileUrl, historySharingEnabled } = useSession();
  const isAndroid = currentPlatform() === "android";
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    if (!touch || touch.clientX > 32) {
      swipeStart.current = null;
      return;
    }
    swipeStart.current = { x: touch.clientX, y: touch.clientY };
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    const start = swipeStart.current;
    swipeStart.current = null;
    const touch = event.changedTouches[0];
    if (!start || !touch) return;
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    // Android 시스템 뒤로가기가 없는 PWA 환경을 위한 왼쪽 가장자리 스와이프.
    if (dx > 70 && dy < 50) onBack();
  }

  const messagesQuery = useInfiniteQuery({
    queryKey: ["messages", conversation.id],
    queryFn: ({ pageParam }) =>
      api<MessagePage>(
        `/api/conversations/${conversation.id}/messages${pageParam ? `?before=${pageParam}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor,
  });

  // 내 다른 기기에서 보낸 메시지에 기기 이름을 표시하기 위해 내 기기 목록을 읽는다.
  const ownDevicesQuery = useQuery({
    queryKey: ["devices"],
    queryFn: () =>
      api<{ devices: Device[] }>("/api/devices").then((response) => response.devices),
    staleTime: 60_000,
  });

  const readsQuery = useQuery({
    queryKey: ["conversation-reads", conversation.id],
    queryFn: () =>
      api<{ reads: ReadReceipt[] }>(
        `/api/conversations/${conversation.id}/reads`,
      ).then((response) => response.reads),
    staleTime: 2_000,
    refetchInterval: 5_000,
  });

  const pinnedQuery = useQuery({
    queryKey: ["pinned", conversation.id],
    queryFn: () =>
      api<MessagePage>(
        `/api/conversations/${conversation.id}/messages?limit=20&pinned=1`,
      ),
    refetchInterval: 30_000,
  });
  const pinnedMessages = useMemo(
    () => pinnedQuery.data?.messages ?? [],
    [pinnedQuery.data],
  );
  const [pinnedTexts, setPinnedTexts] = useState<Record<string, string>>({});

  // 고정 메시지는 배너에 미리보기로 보여준다(복호화 실패 시 자리표시).
  useEffect(() => {
    if (pinnedMessages.length === 0) {
      setPinnedTexts({});
      return;
    }
    let cancelled = false;
    void Promise.all(
      pinnedMessages.slice(0, 5).map(async (message) => {
        try {
          return { id: message.id, text: await decryptMessageText(identity, message) };
        } catch {
          return { id: message.id, text: "" };
        }
      }),
    ).then((rows) => {
      if (cancelled) return;
      const next: Record<string, string> = {};
      for (const row of rows) {
        if (row.text) next[row.id] = row.text;
      }
      setPinnedTexts(next);
    });
    return () => {
      cancelled = true;
    };
  }, [identity, pinnedMessages]);

  const pinMutation = useMutation({
    mutationFn: (input: { messageId: string; pinned: boolean }) =>
      api(`/api/conversations/${conversation.id}/messages/${input.messageId}/pin`, {
        method: "PUT",
        body: { pinned: input.pinned },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["pinned", conversation.id] });
      void queryClient.invalidateQueries({ queryKey: ["messages", conversation.id] });
    },
  });

  const devicesQuery = useQuery({
    queryKey: ["conversation-devices", conversation.id],
    queryFn: () =>
      api<{ devices: ActiveDevice[] }>(
        `/api/conversations/${conversation.id}/devices`,
      ).then((response) => response.devices),
    staleTime: 0,
    refetchInterval: 60_000,
  });

  const muteMutation = useMutation({
    mutationFn: (muted: boolean) =>
      api<{ muted: boolean }>(`/api/conversations/${conversation.id}/notification`, {
        method: "PUT",
        body: { muted },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (input: { messageId: string; scope: "me" | "all" }) =>
      api<{ deletedMessageIds: string[]; scope: "me" | "all" }>(
        `/api/conversations/${conversation.id}/messages/${input.messageId}?scope=${input.scope}`,
        { method: "DELETE" },
      ),
    onSuccess: (response) => {
      const removed = new Set(response.deletedMessageIds);
      queryClient.setQueryData<InfiniteData<MessagePage>>(
        ["messages", conversation.id],
        (data) => {
          if (!data) return data;
          const pages = data.pages.map((page) => ({
            ...page,
            messages: page.messages.filter((message) => !removed.has(message.id)),
          }));
          return { ...data, pages };
        },
      );
      for (const id of removed) {
        deleteDecryptedMessageCache(id);
        void removeIndexedMessages([id]);
      }
      void queryClient.invalidateQueries({
        queryKey: ["messages", conversation.id],
      });
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      setDeleteTarget(null);
      setSendError(null);
    },
    onError: (error) => {
      setSendError(
        error instanceof ApiError ? error.message : t("chat.deleteMessageFailed"),
      );
    },
  });

  const [draft, setDraft] = useState("");
  /** 다음 전송을 한 번 보기로 보낼지. */
  const [viewOnce, setViewOnce] = useState(false);
  /** 수신자가 이번 세션에서 이미 연 한 번 보기 메시지(내용 표시용). */
  const [openedViewOnce, setOpenedViewOnce] = useState<Set<string>>(() => new Set());
  /** 첨부할 링크 미리보기(서버가 OG 메타데이터만 가져오고 저장하지 않는다). */
  const [linkPreview, setLinkPreview] = useState<LinkPreviewMeta | null>(null);
  const [linkPreviewBusy, setLinkPreviewBusy] = useState(false);
  const [linkPreviewError, setLinkPreviewError] = useState<string | null>(null);
  /** 진행 중/실패한 첨부 업로드(진행률·취소·재시도). */
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [recordingSeconds, setRecordingSeconds] = useState<number | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderChunksRef = useRef<Blob[]>([]);
  const recorderStreamRef = useRef<MediaStream | null>(null);
  const recordingTimerRef = useRef<number | undefined>(undefined);
  const recordingStartedAtRef = useRef(0);
  const voiceSupported =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== "undefined";
  const recoveredAt = recoveredAtFor(identity.deviceId);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [safety, setSafety] = useState<SafetyNumber | null>(null);
  const [safetyOpen, setSafetyOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  /** 첨부 모아보기(이 기기에서 복호화한 범위). */
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [safetyChanged, setSafetyChanged] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [autoDeleteOpen, setAutoDeleteOpen] = useState(false);
  // 대화 내 검색: 로컬(IndexedDB) 인덱스에서만 찾는다.
  const [searchOpen, setSearchOpen] = useState(false);
  /** 모바일: 보조 액션 시트 열림. */
  const [actionsOpen, setActionsOpen] = useState(false);
  /** 입력창 왼쪽 도구(음성·위치·한번보기·첨부) 접기. */
  const [toolsOpen, setToolsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchableMessage[]>([]);
  const [searchPending, setSearchPending] = useState(false);
  // 상대 별명 편집 다이얼로그.
  const [aliasOpen, setAliasOpen] = useState(false);
  const [aliasDraft, setAliasDraft] = useState("");
  // 오프라인 전송 큐(이 대화).
  const [outbox, setOutbox] = useState<OutgoingMessage[]>([]);
  const flushingRef = useRef(false);
  const [replyTarget, setReplyTarget] = useState<{
    message: MessageView;
    text: string;
  } | null>(null);
  const [editing, setEditing] = useState<{ messageId: string; text: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MessageView | null>(null);
  const [callHistoryOpen, setCallHistoryOpen] = useState(false);
  /** "N분 전" 표기를 주기적으로 갱신하기 위한 현재 시각(30초 간격). */
  const [clockTick, setClockTick] = useState(() => Date.now());
  /** 상대가 방금 오프라인이 된 시각. 서버 last_seen 반영 전에도 정확히 표시한다. */
  const [peerOfflineSince, setPeerOfflineSince] = useState<{
    peerId: string;
    at: number;
  } | null>(null);
  const peerWasOnlineRef = useRef(false);
  const [reactionState, setReactionState] = useState<
    Map<string, { counts: Map<string, number>; mine: string | null }>
  >(new Map());
  const pendingRef = useRef<PendingMessage | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const lastMarkedReadRef = useRef<string | null>(null);
  const typingTimerRef = useRef<number | undefined>(undefined);
  const lastTypingAtRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  /** 채팅방 진입 1회 위치 전송을 대화방별로 한 번만 수행한다. */
  const autoLocationSentRef = useRef<string | null>(null);

  const messages = useMemo(
    () => (messagesQuery.data?.pages ?? []).flatMap((page) => page.messages),
    [messagesQuery.data],
  );
  const textMessages = useMemo(
    () => messages.filter((message) => message.kind === "text"),
    [messages],
  );
  const inaccessibleCount = useMemo(
    () =>
      textMessages.filter(
        (message) => message.key === null && message.senderKeyId === null,
      ).length,
    [textMessages],
  );

  const [callTargetsOpen, setCallTargetsOpen] = useState(false);
  const [callTargets, setCallTargets] = useState<CallTarget[]>([]);
  const [callTargetMedia, setCallTargetMedia] = useState<"audio" | "video">("audio");
  const [callNotice, setCallNotice] = useState<string | null>(null);

  // 채팅방을 열 때 한 번만 현재 위치를 서버에 올린다.
  // 위치 권한이 이미 허용된 경우에만 조용히 시도하고, 권한 팝업은 띄우지 않는다.
  useEffect(() => {
    const peer = conversation.peer;
    if (conversation.kind !== "direct") return;
    if (!peer || peer.deleted || conversation.blocked) return;
    // 사용자가 이 기기에서 명시적으로 켠 경우에만 동작한다.
    if (!autoLocationOnChatStartEnabled()) return;

    let cancelled = false;
    void (async () => {
      if (!(await geolocationAlreadyGranted())) return;
      if (cancelled || autoLocationSentRef.current === conversation.id) return;
      autoLocationSentRef.current = conversation.id;
      try {
        const location = await requestCurrentLocation({
          timeoutMs: 8_000,
          enableHighAccuracy: false,
        });
        if (cancelled) return;
        await sendAutoLocation({
          ...location,
          at: new Date().toISOString(),
        });
      } catch {
        // 자동 전송 실패는 채팅 화면에 노출하지 않는다.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [conversation.id, conversation.kind, conversation.peer, conversation.blocked]);

  useEffect(() => {
    if (!callNotice) return;
    const timer = window.setTimeout(() => setCallNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [callNotice]);

  // 과거 메시지를 읽을 수 없고 이력 공유가 켜져 있으면 내 다른 기기에 키 공유를 요청한다.
  const lastHistorySyncRef = useRef(0);
  function requestHistorySyncOnce(): void {
    if (!historySharingEnabled) return;
    const now = Date.now();
    if (now - lastHistorySyncRef.current < 15_000) return;
    lastHistorySyncRef.current = now;
    void requestHistorySync(conversation.id).catch(() => undefined);
  }
  useEffect(() => {
    if (inaccessibleCount === 0) return;
    requestHistorySyncOnce();
  }, [inaccessibleCount, conversation.id, historySharingEnabled]);

  /**
   * 통화 버튼: 상대의 **온라인 기기**를 조회해
   * 1대면 바로, 여러 대면 선택 후 그 기기에만 벨을 울린다(온라인 기기가 없으면 발신 불가).
   */
  async function beginCall(media: "audio" | "video"): Promise<void> {
    if (!peer?.id) return;
    const base = {
      conversationId: conversation.id,
      peerUserId: peer.id,
      peerLabel: peer.username ? `@${peer.username}` : t("chat.peerFallback"),
      media,
    };
    try {
      const response = await api<{ targets: CallTarget[] }>(
        `/api/call/targets?conversationId=${conversation.id}`,
      );
      const targets = response.targets;
      if (targets.length === 0) {
        setCallNotice(t("call.error.peerOffline"));
        return;
      }
      if (targets.length === 1) {
        await call.startCall({ ...base, targetDeviceId: targets[0]?.id });
        return;
      }
      setCallTargets(targets);
      setCallTargetMedia(media);
      setCallTargetsOpen(true);
    } catch {
      setCallNotice(t("call.error.peerOffline"));
    }
  }
  const chronological = useMemo(() => [...textMessages].reverse(), [textMessages]);
  const latestId = textMessages[0]?.id;

  const [searchParams, setSearchParams] = useSearchParams();
  const anchorId = searchParams.get("anchor");
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const anchorAttemptsRef = useRef(0);

  // 검색 결과(?anchor=)로 넘어온 메시지로 스크롤한다. 아직 로드되지 않았으면 {t("chat.loadPrevious")}를 더 불러온다.
  useEffect(() => {
    if (!anchorId) {
      anchorAttemptsRef.current = 0;
      return;
    }
    const found = chronological.some((message) => message.id === anchorId);
    if (!found) {
      const canLoadMore =
        messagesQuery.hasNextPage &&
        !messagesQuery.isFetchingNextPage &&
        anchorAttemptsRef.current < 20;
      if (canLoadMore) {
        anchorAttemptsRef.current += 1;
        void messagesQuery.fetchNextPage();
      } else if (!messagesQuery.hasNextPage) {
        // 더 불러올 이력이 없으면 이동을 포기하고 파라미터를 정리한다.
        setSearchParams({}, { replace: true });
      }
      return;
    }
    document
      .getElementById(`message-${anchorId}`)
      ?.scrollIntoView({ block: "center" });
    setHighlightId(anchorId);
    setSearchParams({}, { replace: true });
  }, [
    anchorId,
    chronological,
    messagesQuery.hasNextPage,
    messagesQuery.isFetchingNextPage,
    messagesQuery.fetchNextPage,
    setSearchParams,
  ]);

  // 이동한 메시지는 잠시 강조한다.
  useEffect(() => {
    if (!highlightId) return;
    const timer = window.setTimeout(() => setHighlightId(null), 2_500);
    return () => window.clearTimeout(timer);
  }, [highlightId]);

  const firstUnreadId = useMemo(() => {
    if (conversation.unreadCount <= 0) return null;
    const mine = (readsQuery.data ?? []).find((read) => read.userId === currentUserId);
    if (!mine) return chronological[0]?.id ?? null;
    const index = chronological.findIndex(
      (message) => message.id === mine.lastReadMessageId,
    );
    if (index === -1) return null;
    return chronological[index + 1]?.id ?? null;
  }, [conversation.unreadCount, readsQuery.data, currentUserId, chronological]);

  function jumpToMessage(messageId: string): void {
    const node = document.getElementById(`message-${messageId}`);
    if (node) {
      node.scrollIntoView({ block: "center" });
      setHighlightId(messageId);
      return;
    }
    // 아직 로드되지 않은 {t("chat.loadPrevious")}면 앵커로 이동해 이어 불러온다.
    setSearchParams({ anchor: messageId }, { replace: true });
  }

  const editsByTarget = useMemo(() => {
    const edits = new Map<string, MessageView>();
    for (const message of messages) {
      if (message.kind !== "edit" || !message.targetMessageId) continue;
      const previous = edits.get(message.targetMessageId);
      if (
        !previous ||
        message.createdAt > previous.createdAt ||
        (message.createdAt === previous.createdAt && message.id > previous.id)
      ) {
        edits.set(message.targetMessageId, message);
      }
    }
    return edits;
  }, [messages]);
  const messageById = useMemo(
    () => new Map(messages.map((message) => [message.id, message])),
    [messages],
  );
  const reactionMessages = useMemo(
    () =>
      messages.filter(
        (message) => message.kind === "reaction" && message.targetMessageId !== null,
      ),
    [messages],
  );

  // 자동 삭제로 서버에서 사라진 메시지의 복호화 캐시도 함께 제거한다.
  const decryptedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    decryptedIdsRef.current = new Set();
  }, [conversation.id]);
  useEffect(() => {
    const current = new Set(chronological.map((message) => message.id));
    for (const id of decryptedIdsRef.current) {
      if (!current.has(id)) {
        deleteDecryptedMessageCache(id);
        void removeIndexedMessages([id]);
      }
    }
    decryptedIdsRef.current = current;
  }, [chronological]);

  useEffect(() => {
    let cancelled = false;
    const latest = new Map<string, MessageView>();
    for (const message of reactionMessages) {
      const key = `${message.targetMessageId ?? ""}:${message.senderUserId}`;
      const previous = latest.get(key);
      if (
        !previous ||
        message.createdAt > previous.createdAt ||
        (message.createdAt === previous.createdAt && message.id > previous.id)
      ) {
        latest.set(key, message);
      }
    }
    void Promise.all(
      [...latest.values()].map(async (message) => ({
        message,
        text: await decryptMessageText(identity, message),
      })),
    ).then((entries) => {
      if (cancelled) return;
      const next = new Map<
        string,
        { counts: Map<string, number>; mine: string | null }
      >();
      for (const entry of entries) {
        const { message, text } = entry;
        if (!message.targetMessageId || !text) continue;
        let payload: { emoji?: unknown; op?: unknown };
        try {
          payload = JSON.parse(text) as { emoji?: unknown; op?: unknown };
        } catch {
          continue;
        }
        const emoji = typeof payload.emoji === "string" ? payload.emoji.trim() : "";
        if (!emoji) continue;
        const aggregate = next.get(message.targetMessageId) ?? {
          counts: new Map<string, number>(),
          mine: null,
        };
        if (payload.op === "remove") {
          if (message.senderUserId === currentUserId) aggregate.mine = null;
        } else {
          aggregate.counts.set(emoji, (aggregate.counts.get(emoji) ?? 0) + 1);
          if (message.senderUserId === currentUserId) aggregate.mine = emoji;
        }
        next.set(message.targetMessageId, aggregate);
      }
      setReactionState(next);
    });
    return () => {
      cancelled = true;
    };
  }, [identity, currentUserId, reactionMessages]);
  const typing = typingUsers(conversation.id);
  const isGroup = conversation.kind === "group";
  const otherReads = useMemo(
    () => (readsQuery.data ?? []).filter((read) => read.userId !== currentUserId),
    [readsQuery.data, currentUserId],
  );

  function readMetaFor(message: MessageView): { label: string; detail: string } | undefined {
    if (!readsQuery.isSuccess) return undefined;
    const readers = readersFor(otherReads, Date.parse(message.createdAt), currentUserId).map(
      (read) => ({
        label: senderLabel(read.userId),
        lastReadMessageId: read.lastReadMessageId,
        readAt: read.readAt,
        updatedAt: read.updatedAt,
      }),
    );
    return describeReads({ isGroup, readers, messageId: message.id, clock: formatClock });
  }
  const peer = conversation.peer;
  const peerName = isGroup
    ? (conversation.name ?? t("sidebar.group"))
    : (peer?.username ?? t("sidebar.deletedUser"));
  // 로컬 별명(이 기기에서만). 1:1 대화에서만 표시/편집한다.
  const aliases = useSyncExternalStore(subscribeAliases, loadAliases);
  const peerAlias = !isGroup && peer ? (aliases[peer.id] ?? "") : "";
  const peerDisplayName = peerAlias || peerName;
  const peerDeleted = !isGroup && Boolean(peer?.deleted);
  const blocked = isGroup ? null : conversation.blocked;
  const call = useCall();
  const canCall = !isGroup && call.enabled && Boolean(peer) && !peerDeleted && blocked === null;

  // 대화 참여자가 나에게 실시간 위치를 공유 중이면 이름 옆에 표시한다.
  const liveParticipantIds = useMemo(
    () =>
      isGroup
        ? conversation.members.map((member) => member.id)
        : peer
          ? [peer.id]
          : [],
    [isGroup, conversation.members, peer],
  );
  const liveSharesQuery = useQuery({
    queryKey: ["live-shares"],
    queryFn: fetchLiveShares,
    enabled: liveParticipantIds.length > 0,
    refetchInterval: 30_000,
  });
  const incomingLiveShare = useMemo(
    () => findActiveIncomingShare(liveSharesQuery.data ?? [], liveParticipantIds),
    [liveSharesQuery.data, liveParticipantIds],
  );
  const incomingLiveShareFresh = useMemo(() => {
    if (!incomingLiveShare?.lastPointAt) return false;
    const lastPointAt = Date.parse(incomingLiveShare.lastPointAt);
    return Number.isFinite(lastPointAt) && Date.now() - lastPointAt <= LIVE_SHARE_FRESH_MS;
  }, [incomingLiveShare]);

  // 부재중 통화 배지: 대화를 열면 확인 처리하고 목록 배지를 지운다.
  useEffect(() => {
    if (conversation.missedCallCount <= 0) return;
    let cancelled = false;
    void api(`/api/conversations/${conversation.id}/calls/seen`, { method: "POST" })
      .then(() => {
        if (!cancelled) void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [conversation.id, conversation.missedCallCount, queryClient]);
  const memberNames = useMemo(
    () =>
      new Map(
        conversation.members.map((member) => [
          member.id,
          member.username ?? t("sidebar.deletedUser"),
        ]),
      ),
    [conversation.members],
  );
  /** 멘션 강조·자동완성에 쓰는 참여자 username 목록(나 포함). */
  const mentionNames = useMemo(
    () => [...new Set([...memberNames.values(), currentUsername])],
    [memberNames, currentUsername],
  );
  const mentionOptions = useMemo(() => {
    if (mentionQuery === null) return [];
    const query = mentionQuery.toLowerCase();
    return mentionNames
      .filter((name) => name.toLowerCase() !== currentUsername.toLowerCase())
      .filter((name) => name.toLowerCase().startsWith(query))
      .slice(0, 6);
  }, [mentionQuery, mentionNames, currentUsername]);
  const typingNames = typing
    .map((userId) => memberNames.get(userId))
    .filter((name): name is string => Boolean(name));
  const peerOnline =
    !isGroup && peer ? onlineUsers(conversation.id).includes(peer.id) : false;
  // 상대가 방금 오프라인이 되었다면 그 시점을, 아니면 서버가 내려준 마지막 접속 시각을 쓴다.
  const peerSeenAt =
    !isGroup && peer
      ? peerOfflineSince?.peerId === peer.id
        ? new Date(peerOfflineSince.at).toISOString()
        : peer.lastSeenAt
      : null;
  const peerRelativeSeen = peerSeenAt
    ? formatRelativeTime(peerSeenAt, clockTick, locale)
    : "";
  /** 본문에 URL 이 있으면 미리보기 버튼을 노출한다. */
  const draftUrl = extractFirstUrl(draft);

  // 본문에서 URL 이 사라지면 첨부해 둔 미리보기도 버린다.
  useEffect(() => {
    if (linkPreview && !draft.includes(linkPreview.url)) setLinkPreview(null);
  }, [draft, linkPreview]);

  useEffect(() => {
    // 대화별로 저장해 둔 초안을 복원한다(대화를 바꿔도 쓰던 글이 남는다).
    setDraft(loadDraft(conversation.id));
    // 다른 대화로 넘어가면 검색 상태는 초기화한다.
    setSearchOpen(false);
    setSearchQuery("");
    setSearchResults([]);
    setSearchPending(false);
    setAliasOpen(false);
    setAliasDraft("");
    // 이 대화에 남아 있는 전송 대기 메시지를 불러온다.
    void listOutgoing(conversation.id).then(setOutbox);
    setAttachments([]);
    setAttachmentError(null);
    setSendError(null);
    setReplyTarget(null);
    setEditing(null);
    setDeleteTarget(null);
    pendingRef.current = null;
    lastMarkedReadRef.current = null;
    cancelRecording();
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [conversation.id]);

  // 대화가 바뀌면 오프라인 감지 상태를 초기화한다.
  useEffect(() => {
    peerWasOnlineRef.current = peerOnline;
    setPeerOfflineSince(null);
  }, [conversation.id]);

  // 상대가 온라인 → 오프라인으로 바뀌는 순간을 기록한다(서버 갱신 전에도 "방금 전" 표시).
  useEffect(() => {
    const peerId = peer?.id;
    if (!peerId) {
      peerWasOnlineRef.current = false;
      setPeerOfflineSince(null);
      return;
    }
    if (peerOnline) {
      peerWasOnlineRef.current = true;
      setPeerOfflineSince(null);
      return;
    }
    if (peerWasOnlineRef.current) setPeerOfflineSince({ peerId, at: Date.now() });
    peerWasOnlineRef.current = false;
  }, [peer?.id, peerOnline]);

  // "N분 전" 문구가 오래된 채로 남지 않도록 주기적으로 다시 렌더링한다.
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // 입력 중인 글을 대화별 초안으로 저장한다(빈 값이면 저장 키를 지운다).
  useEffect(() => {
    saveDraft(conversation.id, draft);
  }, [conversation.id, draft]);

  // 대화 내 검색: 200ms 디바운스 후 로컬 인덱스에서만 조회한다.
  useEffect(() => {
    const needle = searchQuery.trim();
    if (!searchOpen || needle.length === 0) {
      setSearchResults([]);
      setSearchPending(false);
      return;
    }
    let cancelled = false;
    setSearchPending(true);
    const timer = window.setTimeout(() => {
      void searchMessages(needle, { conversationId: conversation.id, limit: 30 }).then(
        (rows) => {
          if (cancelled) return;
          setSearchResults(rows);
          setSearchPending(false);
        },
      );
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [conversation.id, searchOpen, searchQuery]);

  // 연결이 돌아오면 대기 중인 메시지를 자동으로 다시 보낸다.
  useEffect(() => {
    if (outbox.length === 0) return;
    if (connection === "open") void flushOutbox();
    const onOnline = () => void flushOutbox();
    window.addEventListener("online", onOnline);
    const timer = window.setInterval(() => {
      if (navigator.onLine) void flushOutbox();
    }, 10_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.clearInterval(timer);
    };
  }, [conversation.id, connection, outbox.length]);

  // 컴포넌트가 사라질 때도 마이크 스트림과 타이머를 정리한다.
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
      recorderStreamRef.current?.getTracks().forEach((track) => track.stop());
      if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [conversation.id, latestId]);

  useEffect(() => {
    if (!latestId || lastMarkedReadRef.current === latestId) return;
    lastMarkedReadRef.current = latestId;
    void api(`/api/conversations/${conversation.id}/read`, {
      method: "PUT",
      body: { messageId: latestId },
    })
      .then(() => queryClient.invalidateQueries({ queryKey: ["conversations"] }))
      .catch(() => {
        lastMarkedReadRef.current = null;
      });
  }, [conversation.id, latestId, queryClient]);

  useEffect(() => {
    const devices = devicesQuery.data;
    if (!devices || devices.length === 0) {
      setSafety(null);
      setSafetyChanged(false);
      return;
    }
    let cancelled = false;
    void computeSafetyNumber(devices)
      .then((value) => {
        if (cancelled || !value) return;
        setSafety(value);
        const storageKey = `onemoments:safety:${conversation.id}`;
        const stored = localStorage.getItem(storageKey);
        if (!stored) {
          localStorage.setItem(storageKey, value.hex);
          setSafetyChanged(false);
        } else {
          setSafetyChanged(stored !== value.hex);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [conversation.id, devicesQuery.data]);

  function acknowledgeSafetyChange(): void {
    if (!safety) return;
    localStorage.setItem(`onemoments:safety:${conversation.id}`, safety.hex);
    setSafetyChanged(false);
  }

  useEffect(() => {
    return () => {
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    };
  }, []);

  async function loadDevices(): Promise<ActiveDevice[]> {
    return queryClient.fetchQuery({
      queryKey: ["conversation-devices", conversation.id],
      queryFn: () =>
        api<{ devices: ActiveDevice[] }>(
          `/api/conversations/${conversation.id}/devices`,
        ).then((response) => response.devices),
      staleTime: 0,
    });
  }

  async function postEncrypted(
    pending: PendingMessage,
  ): Promise<{ message: MessageView; prepared: PreparedSenderKeyMessage | null }> {
    let prepared: PreparedSenderKeyMessage | null = null;
    const send = async () => {
      const devices = await loadDevices();
      if (conversation.kind === "group") {
        prepared = await prepareSenderKeyMessage({
          identity,
          conversationId: conversation.id,
          clientMessageId: pending.clientMessageId,
          plaintext: pending.plaintext,
          devices: devices.map((device) => ({
            deviceId: device.id,
            identityPublicKey: device.identityPublicKey,
            signedPreKeyId: device.signedPreKeyId,
            signedPreKeyPublicKey: device.signedPreKeyPublicKey,
            oneTimePreKeyId: device.oneTimePreKeyId,
            oneTimePreKeyPublicKey: device.oneTimePreKeyPublicKey,
          })),
          memberCount: conversation.memberCount,
        });
        const response = await api<{ message: MessageView }>(
          `/api/conversations/${conversation.id}/messages`,
          {
            method: "POST",
            body: {
              ...prepared.payload,
              kind: pending.kind ?? "text",
              ...(pending.viewOnce ? { viewOnce: true } : {}),
              ...(pending.targetMessageId
                ? { targetMessageId: pending.targetMessageId }
                : {}),
            },
          },
        );
        return response;
      }

      const payload = await encryptMessage({
        identity,
        conversationId: conversation.id,
        clientMessageId: pending.clientMessageId,
        plaintext: pending.plaintext,
        recipients: devices.map((device) => ({
          deviceId: device.id,
          identityPublicKey: device.identityPublicKey,
          signedPreKeyId: device.signedPreKeyId,
          signedPreKeyPublicKey: device.signedPreKeyPublicKey,
          oneTimePreKeyId: device.oneTimePreKeyId,
          oneTimePreKeyPublicKey: device.oneTimePreKeyPublicKey,
        })),
      });
      const response = await api<{ message: MessageView }>(
        `/api/conversations/${conversation.id}/messages`,
        {
          method: "POST",
          body: {
            ...payload,
            kind: pending.kind ?? "text",
            ...(pending.viewOnce ? { viewOnce: true } : {}),
            ...(pending.targetMessageId
              ? { targetMessageId: pending.targetMessageId }
              : {}),
          },
        },
      );
      return response;
    };

    try {
      const response = await send();
      return { ...response, prepared };
    } catch (error) {
      if (error instanceof ApiError && error.code === "DEVICE_SET_CHANGED") {
        const response = await send();
        return { ...response, prepared };
      }
      throw error;
    }
  }

  /** 전송하지 못한 메시지를 로컬 큐에 보관하고 안내를 띄운다. */
  async function enqueuePending(pending: PendingMessage): Promise<void> {
    await enqueueOutgoing({
      id: pending.clientMessageId,
      conversationId: conversation.id,
      text: pending.plaintext,
      kind: pending.kind,
      viewOnce: pending.viewOnce,
      targetMessageId: pending.targetMessageId,
    });
    setOutbox(await listOutgoing(conversation.id));
    if (pendingRef.current === pending) pendingRef.current = null;
    setSendError(t("chat.sendErrorOffline"));
  }

  async function deliver(
    pending: PendingMessage,
    options: { queueOnNetworkError?: boolean } = {},
  ): Promise<"sent" | "queued" | "failed"> {
    setSending(true);
    setSendError(null);
    try {
      if (options.queueOnNetworkError !== false) {
        // 오프라인이면 요청을 시도하지 않고 바로 큐에 넣는다(요청이 멈추는 것을 방지).
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          await enqueuePending(pending);
          return "queued";
        }
        // 이미 대기 중인 메시지가 있으면 순서를 지키기 위해 새 메시지도 큐에 넣는다.
        const waiting = await listOutgoing(conversation.id);
        if (waiting.length > 0) {
          await enqueuePending(pending);
          return "queued";
        }
      }
      const { message, prepared } = await postEncrypted(pending);
      if (prepared) {
        await commitSenderKeyMessage(prepared);
        await rememberHistoryKey({
          deviceId: identity.deviceId,
          messageId: message.id,
          messageKey: prepared.messageKey,
        });
      }
      prependMessage(queryClient, conversation.id, message);
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      if (pendingRef.current === pending) pendingRef.current = null;
      sendTyping(conversation.id, "stop");
      return "sent";
    } catch (error) {
      if (!(error instanceof ApiError)) {
        // 네트워크 단절로 실패하면 로컬 큐에 보관하고 연결되면 다시 보낸다.
        if (options.queueOnNetworkError !== false) {
          await enqueuePending(pending);
        } else {
          setSendError(t("chat.sendErrorOffline"));
        }
        return "queued";
      }
      if (error.code === "PEER_DELETED") {
        setSendError(t("chat.sendErrorPeerDeleted"));
      } else if (error.code === "USER_BLOCKED") {
        setSendError(t("chat.sendErrorBlocked"));
      } else {
        setSendError(error.message);
      }
      return "failed";
    } finally {
      setSending(false);
    }
  }

  /** 큐에 남은 메시지를 보낸 순서대로 다시 보낸다. 실패하면 그 자리에서 멈춘다. */
  async function flushOutbox(): Promise<void> {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      const rows = await listOutgoing(conversation.id);
      for (const row of rows) {
        if (!navigator.onLine && connection !== "open") break;
        const result = await deliver(
          {
            clientMessageId: row.id,
            plaintext: row.text,
            kind: row.kind as PendingMessage["kind"],
            viewOnce: row.viewOnce,
            targetMessageId: row.targetMessageId,
          },
          { queueOnNetworkError: false },
        );
        if (result === "sent") {
          await removeOutgoing(row.id);
          continue;
        }
        if (result === "queued") {
          await markOutgoingAttempt(row.id);
          break;
        }
        // 영구 실패(차단·삭제 등)는 큐에서 제거하고 오류를 보여준다.
        await removeOutgoing(row.id);
      }
    } finally {
      flushingRef.current = false;
      setOutbox(await listOutgoing(conversation.id));
    }
  }

  /** 파일 선택·드래그&드롭·붙여넣기가 모두 이 경로로 들어온다(여러 파일 허용). */
  function addAttachmentFiles(files: File[]): void {
    if (files.length === 0) return;
    const accepted: PendingAttachment[] = [];
    let remaining = MAX_ATTACHMENT_COUNT - attachments.length;
    let error: string | null = null;

    for (const file of files) {
      if (remaining <= 0) {
        error = t("chat.attachmentLimit", { max: MAX_ATTACHMENT_COUNT });
        break;
      }
      if (file.size === 0) {
        error = t("chat.attachmentEmpty");
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        error = t("chat.attachmentTooBig");
        continue;
      }
      accepted.push({
        id: crypto.randomUUID(),
        file,
        // 브라우저가 원본 이름을 주지 못하면 날짜 기반 이름으로 채우고, 사용자가 수정할 수 있다.
        name: suggestedAttachmentName(file),
      });
      remaining -= 1;
    }

    setAttachmentError(error);
    if (accepted.length > 0) setAttachments((current) => [...current, ...accepted]);
  }

  function renameAttachment(id: string, name: string): void {
    setAttachments((current) =>
      current.map((item) => (item.id === id ? { ...item, name } : item)),
    );
  }

  function removeAttachment(id: string): void {
    setAttachments((current) => current.filter((item) => item.id !== id));
    setAttachmentError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleAttachmentChange(event: ChangeEvent<HTMLInputElement>): void {
    addAttachmentFiles(Array.from(event.target.files ?? []));
    // 같은 파일을 다시 선택할 수 있도록 input 을 비운다.
    event.target.value = "";
  }

  function handleAttachmentDrop(event: DragEvent<HTMLDivElement>): void {
    if (sending || editing) return;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    addAttachmentFiles(files);
  }

  function handleAttachmentPaste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    addAttachmentFiles(files);
  }

  function clearAttachment(): void {
    setAttachments([]);
    setAttachmentError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function startRecording(): Promise<void> {
    if (recordingSeconds !== null) return;
    if (!voiceSupported) {
      setAttachmentError(t("chat.voiceUnsupported"));
      return;
    }
    setAttachmentError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = pickVoiceMimeType((type) => MediaRecorder.isTypeSupported(type));
      if (!mime) {
        stream.getTracks().forEach((track) => track.stop());
        setAttachmentError(t("chat.voiceFormat"));
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType: mime });
      recorderChunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recorderChunksRef.current.push(event.data);
      };
      recorder.onstop = async () => {
        const blob = new Blob(recorderChunksRef.current, { type: mime });
        recorderChunksRef.current = [];
        stream.getTracks().forEach((track) => track.stop());
        recorderStreamRef.current = null;
        recorderRef.current = null;
        if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
        const seconds = Math.max(
          1,
          Math.round((Date.now() - recordingStartedAtRef.current) / 1000),
        );
        setRecordingSeconds(null);
        if (blob.size === 0) return;
        if (blob.size > MAX_ATTACHMENT_BYTES) {
          setAttachmentError(t("chat.voiceTooBig"));
          return;
        }
        const name = voiceFileName(mime);
        const file = new File([blob], name, { type: mime, lastModified: Date.now() });
        // 파형은 송신자가 한 번만 계산해 암호문에 담는다(수신자는 그리기만 한다).
        const waveform = await computeWaveform(await blob.arrayBuffer());
        setAttachments((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            file,
            name,
            durationSeconds: seconds,
            ...(waveform ? { waveform } : {}),
          },
        ]);
      };
      recorderRef.current = recorder;
      recorderStreamRef.current = stream;
      recordingStartedAtRef.current = Date.now();
      setRecordingSeconds(0);
      recorder.start();
      recordingTimerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - recordingStartedAtRef.current) / 1000);
        setRecordingSeconds(elapsed);
        if (elapsed >= MAX_VOICE_SECONDS) {
          const active = recorderRef.current;
          if (active && active.state !== "inactive") active.stop();
        }
      }, 500);
    } catch {
      setAttachmentError(t("chat.micPermission"));
    }
  }

  function stopRecording(): void {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  }

  function cancelRecording(): void {
    const recorder = recorderRef.current;
    recorderChunksRef.current = [];
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    recorderStreamRef.current?.getTracks().forEach((track) => track.stop());
    recorderStreamRef.current = null;
    recorderRef.current = null;
    if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
    setRecordingSeconds(null);
  }

  async function handleSubmit(event?: FormEvent<HTMLFormElement>): Promise<void> {
    event?.preventDefault();
    const text = draft.trim();
    if (sending) return;

    if (editing) {
      if (!text) return;
      setSending(true);
      setSendError(null);
      try {
        const pending: PendingMessage = {
          clientMessageId: crypto.randomUUID(),
          plaintext: text,
          kind: "edit",
          targetMessageId: editing.messageId,
        };
        pendingRef.current = pending;
        setDraft("");
        await deliver(pending);
        if (pendingRef.current === null) setEditing(null);
      } finally {
        setSending(false);
      }
      return;
    }

    if (!text && attachments.length === 0) return;

    setSending(true);
    setSendError(null);
    setAttachmentError(null);
    try {
      const targetMessageId = replyTarget?.message.id;

      if (attachments.length > 0) {
        // 첨부는 진행률·취소를 보여주기 위해 트레이로 옮겨 하나씩 암호화·업로드한다.
        const items: UploadItem[] = attachments.map((item) => ({
          id: crypto.randomUUID(),
          name: (item.name.trim() || item.file.name).slice(0, ATTACHMENT_NAME_MAX),
          size: item.file.size,
          file: item.file,
          ...(item.durationSeconds !== undefined
            ? { durationSeconds: item.durationSeconds }
            : {}),
          ...(item.waveform ? { waveform: item.waveform } : {}),
          caption: text,
          phase: "encrypting" as const,
          percent: 0,
          controller: null,
        }));
        setUploads((current) => [...current, ...items]);
        setAttachments([]);
        setDraft("");

        const queue: PendingMessage[] = [];
        let captionUsed = false;
        for (const item of items) {
          const pending = await uploadOne(item, !captionUsed, targetMessageId);
          if (!pending) continue;
          captionUsed = true;
          queue.push(pending);
        }
        // 성공한 항목은 트레이에서 제거하고 실패/취소 항목만 남긴다.
        setUploads((current) =>
          current.filter((upload) => upload.phase === "failed" || upload.phase === "cancelled"),
        );
        for (const pending of queue) {
          pendingRef.current = pending;
          await deliver(pending);
        }
        if (pendingRef.current === null) setReplyTarget(null);
        return;
      }

      const pending: PendingMessage = {
        clientMessageId: crypto.randomUUID(),
        plaintext:
          linkPreview !== null ? encodeLinkMessage({ text, preview: linkPreview }) : text,
        kind: "text",
        viewOnce,
        targetMessageId,
      };
      setDraft("");
      pendingRef.current = pending;
      await deliver(pending);
      setViewOnce(false);
      setLinkPreview(null);
      if (pendingRef.current === null) setReplyTarget(null);
    } catch (error) {
      if (error instanceof AttachmentError) {
        setAttachmentError(error.message);
      } else if (error instanceof ApiError) {
        setSendError(
          error.code === "PAYLOAD_TOO_LARGE"
            ? t("chat.attachmentTooLarge")
            : error.message,
        );
      } else {
        setSendError(t("chat.attachmentSendFailed"));
      }
    } finally {
      setSending(false);
    }
  }

  /** 파일 하나를 암호화·업로드해 메시지 페이로드를 만든다(진행률·취소 지원). */
  async function uploadOne(
    item: UploadItem,
    asFirst: boolean,
    targetMessageId: string | undefined,
  ): Promise<PendingMessage | null> {
    const controller = new AbortController();
    setUploads((current) =>
      current.map((upload) =>
        upload.id === item.id
          ? { ...upload, phase: "encrypting", percent: 0, error: undefined, controller }
          : upload,
      ),
    );
    try {
      const encrypted = await encryptAttachment(item.file);
      if (controller.signal.aborted) {
        setUploads((current) =>
          current.map((upload) =>
            upload.id === item.id
              ? { ...upload, phase: "cancelled", controller: null }
              : upload,
          ),
        );
        return null;
      }
      setUploads((current) =>
        current.map((upload) =>
          upload.id === item.id ? { ...upload, phase: "uploading" } : upload,
        ),
      );
      const uploaded = await uploadAttachment({
        conversationId: conversation.id,
        clientMessageId: item.id,
        body: new Blob([encrypted.ciphertext], { type: "application/octet-stream" }),
        signal: controller.signal,
        onProgress: (progress) => {
          setUploads((current) =>
            current.map((upload) =>
              upload.id === item.id ? { ...upload, percent: progress.percent } : upload,
            ),
          );
        },
      });
      return {
        clientMessageId: item.id,
        plaintext: encodeAttachmentPayload({
          id: uploaded.attachment.id,
          name: item.name,
          mime: item.file.type || "application/octet-stream",
          size: item.size,
          key: encrypted.key,
          iv: encrypted.iv,
          text: asFirst ? item.caption : "",
          ...(item.durationSeconds !== undefined
            ? { durationSeconds: item.durationSeconds }
            : {}),
          ...(item.waveform ? { waveform: item.waveform } : {}),
        }),
        kind: "text",
        viewOnce: asFirst ? viewOnce : false,
        targetMessageId: asFirst ? targetMessageId : undefined,
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        setUploads((current) =>
          current.map((upload) =>
            upload.id === item.id
              ? { ...upload, phase: "cancelled", controller: null }
              : upload,
          ),
        );
        return null;
      }
      const message =
        error instanceof AttachmentError
          ? error.message
          : error instanceof ApiError
            ? error.message
            : t("chat.attachmentSendFailedShort");
      setUploads((current) =>
        current.map((upload) =>
          upload.id === item.id
            ? { ...upload, phase: "failed", error: message, controller: null }
            : upload,
        ),
      );
      return null;
    }
  }

  function cancelUpload(id: string): void {
    setUploads((current) =>
      current.map((upload) => {
        if (upload.id !== id) return upload;
        upload.controller?.abort();
        return { ...upload, controller: null };
      }),
    );
  }

  function removeUpload(id: string): void {
    setUploads((current) => current.filter((upload) => upload.id !== id));
  }

  async function retryUpload(item: UploadItem): Promise<void> {
    if (sending) return;
    setSending(true);
    setSendError(null);
    try {
      const pending = await uploadOne(item, true, replyTarget?.message.id);
      if (!pending) return;
      setUploads((current) => current.filter((upload) => upload.id !== item.id));
      pendingRef.current = pending;
      await deliver(pending);
    } finally {
      setSending(false);
    }
  }

  /** 링크 미리보기를 서버에서 가져온다(공개 메타데이터, 서버 저장 없음). */
  async function loadLinkPreview(url: string): Promise<void> {
    if (linkPreviewBusy) return;
    setLinkPreviewBusy(true);
    setLinkPreviewError(null);
    try {
      const response = await api<{ preview: LinkPreviewMeta | null }>(
        `/api/link-preview?url=${encodeURIComponent(url)}`,
      );
      if (response.preview) {
        setLinkPreview(response.preview);
      } else {
        setLinkPreviewError(t("chat.linkPreviewFailed"));
      }
    } catch {
      setLinkPreviewError(t("chat.linkPreviewFailed"));
    } finally {
      setLinkPreviewBusy(false);
    }
  }

  /** 다른 참여자가 보낸 한 번 보기 메시지를 연다(열람 알림 → 서버가 삭제). */
  async function openViewOnce(target: MessageView): Promise<void> {
    setOpenedViewOnce((previous) => {
      const next = new Set(previous);
      next.add(target.id);
      return next;
    });
    try {
      await api(`/api/conversations/${conversation.id}/messages/${target.id}/viewed`, {
        method: "POST",
      });
    } catch {
      // 삭제 알림은 서버/WS 가 처리한다. 실패해도 이미 열어 본 내용은 유지한다.
    }
  }

  /**
   * 채팅 시작 시 동의한 경우 현재 위치를 1회 전송한다.
   * live 공유 세션을 만들지 않고 일반 위치 메시지로만 보낸다.
   */
  async function sendAutoLocation(location: LocationPayload): Promise<void> {
    const pending: PendingMessage = {
      clientMessageId: crypto.randomUUID(),
      plaintext: encodeLocationPayload(location),
      kind: "text",
    };
    pendingRef.current = pending;
    await deliver(pending);
  }

  /**
   * 위치 공유.
   *
   * 지도 이미지(Blob)가 있으면 **암호화 첨부**로 올리고 좌표 메타데이터를 함께 담아 보낸다.
   * 없으면 기존처럼 좌표만 담은 텍스트 메시지로 보낸다(서버는 어느 쪽도 해독할 수 없다).
   */
  async function sendLocation(location: LocationPayload, map: Blob | null): Promise<void> {
    const clientMessageId = crypto.randomUUID();
    const targetMessageId = replyTarget?.message.id;

    if (map) {
      setSending(true);
      setSendError(null);
      try {
        const encrypted = await encryptAttachment(
          new File([map], "location-map.png", { type: "image/png" }),
        );
        const uploaded = await uploadAttachment({
          conversationId: conversation.id,
          clientMessageId,
          body: new Blob([encrypted.ciphertext], { type: "application/octet-stream" }),
        });
        const pending: PendingMessage = {
          clientMessageId,
          plaintext: encodeAttachmentPayload({
            id: uploaded.attachment.id,
            name: "location-map.png",
            mime: "image/png",
            size: map.size,
            key: encrypted.key,
            iv: encrypted.iv,
            text: "",
            location: {
              lat: location.lat,
              lng: location.lng,
              accuracy: location.accuracy,
              at: location.at,
              ...(location.label ? { label: location.label } : {}),
            },
          }),
          kind: "text",
          targetMessageId,
        };
        pendingRef.current = pending;
        await deliver(pending);
        if (pendingRef.current === null) {
          setLocationOpen(false);
          setReplyTarget(null);
        }
      } catch (error) {
        setSendError(
          error instanceof ApiError ? error.message : t("chat.mapImageFailed"),
        );
      } finally {
        setSending(false);
      }
      return;
    }

    const pending: PendingMessage = {
      clientMessageId,
      plaintext: encodeLocationPayload(location),
      kind: "text",
      targetMessageId,
    };
    pendingRef.current = pending;
    await deliver(pending);
    if (pendingRef.current === null) {
      setLocationOpen(false);
      setReplyTarget(null);
    }
  }

  async function reactTo(message: MessageView, emoji: string): Promise<void> {
    const current = reactionState.get(message.id)?.mine ?? null;
    const pending: PendingMessage = {
      clientMessageId: crypto.randomUUID(),
      plaintext: JSON.stringify({
        emoji,
        op: current === emoji ? "remove" : "add",
      }),
      kind: "reaction",
      targetMessageId: message.id,
    };
    pendingRef.current = pending;
    await deliver(pending);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing) return;
    event.preventDefault();
    void handleSubmit();
  }

  function handleDraftChange(value: string, cursor?: number | null) {
    setDraft(value);
    const at = mentionQueryAtCursor(value, cursor ?? value.length);
    setMentionQuery(at ? at.query : null);
    if (!value.trim()) return;
    const now = Date.now();
    if (now - lastTypingAtRef.current > 2_000) {
      sendTyping(conversation.id, "start");
      lastTypingAtRef.current = now;
    }
    if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
    typingTimerRef.current = window.setTimeout(() => {
      sendTyping(conversation.id, "stop");
    }, 2_500);
  }

  function insertMention(username: string): void {
    const textarea = draftRef.current;
    const cursor = textarea?.selectionStart ?? draft.length;
    const next = applyMention(draft, cursor, username);
    setDraft(next.text);
    setMentionQuery(null);
    window.requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(next.cursor, next.cursor);
    });
  }

  // 서식 버튼(B/코드)은 메신저 사용 빈도가 낮아 툴바에서 제거했다. 마크다운 직접 입력은 그대로 지원한다.

  const dayGroups: Array<{ day: string; items: MessageView[] }> = [];
  for (const message of chronological) {
    const day = formatDayLabel(message.createdAt, locale);
    const last = dayGroups.at(-1);
    if (last && last.day === day) last.items.push(message);
    else dayGroups.push({ day, items: [message] });
  }

  function senderLabel(userId: string): string {
    return userId === currentUserId
      ? t("chat.you")
      : (memberNames.get(userId) ?? t("chat.unknownUser"));
  }

  function deviceLabelFor(message: MessageView): string | undefined {
    if (message.senderDeviceId === identity.deviceId) return undefined;

    if (message.senderUserId !== currentUserId) {
      // 1:1 대화에서만 상대 기기 이름을 표시한다(그룹은 표시가 과해 제외).
      if (conversation.kind !== "direct") return undefined;
      // 목록을 아직 받지 못했으면 라벨을 잠시 숨긴다(대체 문구 깜빡임 방지).
      if (!devicesQuery.data) return undefined;
      const peerDevice = devicesQuery.data.find(
        (item) => item.id === message.senderDeviceId,
      );
      // 폐기된 기기에서 보낸 과거 메시지는 이름을 알 수 없다.
      return peerDevice
        ? t("chat.peerDevice", { name: peerDevice.name })
        : t("chat.peerOtherDevice");
    }

    const ownDevice =
      ownDevicesQuery.data?.find((item) => item.id === message.senderDeviceId) ??
      devicesQuery.data?.find((item) => item.id === message.senderDeviceId);
    return ownDevice
      ? t("chat.ownDevice", { name: ownDevice.name })
      : t("chat.ownOtherDevice");
  }

  function reactionsFor(messageId: string): ReactionSummary[] {
    const entry = reactionState.get(messageId);
    if (!entry) return [];
    return [...entry.counts.entries()].map(([emoji, count]) => ({
      emoji,
      count,
      mine: entry.mine === emoji,
    }));
  }

  function replyTargetFor(message: MessageView): MessageView | null {
    if (!message.targetMessageId) return null;
    const target = messageById.get(message.targetMessageId);
    if (!target) return null;
    return editsByTarget.get(target.id) ?? target;
  }

  return (
    <section
      className="flex h-full min-w-0 flex-1 flex-col bg-zinc-50"
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
    >
      <header className="flex items-center gap-1 border-b border-zinc-200 bg-white px-3 py-2 [&>button]:shrink-0 md:gap-3 md:px-5 md:py-3">
        {!isAndroid ? (
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            onClick={onBack}
            aria-label={t("chat.back")}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
        ) : null}
        <div className="relative shrink-0">
          <Avatar
            name={peerDisplayName}
            userId={peer?.id}
            avatarUpdatedAt={peer?.avatarUpdatedAt}
          />
          <button
            type="button"
            onClick={() =>
              incomingLiveShare
                ? navigate(`/live?share=${encodeURIComponent(incomingLiveShare.id)}`)
                : navigate("/live")
            }
            aria-label={
              incomingLiveShare
                ? t(
                    incomingLiveShareFresh ? "live.openShareFrom" : "live.lastKnownFrom",
                    { name: incomingLiveShare.ownerUsername || t("chat.peerFallback") },
                  )
                : t("live.nav")
            }
            title={
              incomingLiveShare
                ? t(
                    incomingLiveShareFresh ? "live.openShareFrom" : "live.lastKnownFrom",
                    { name: incomingLiveShare.ownerUsername || t("chat.peerFallback") },
                  )
                : t("live.nav")
            }
            className={cn(
              "absolute -bottom-1 -right-1 rounded-full bg-white p-1 shadow-sm ring-1 ring-zinc-200 md:hidden",
              incomingLiveShare
                ? incomingLiveShareFresh
                  ? "text-emerald-600"
                  : "text-amber-600"
                : "text-zinc-400",
            )}
          >
            {incomingLiveShare ? (
              <Radio className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <MapPin className="h-3.5 w-3.5" aria-hidden />
            )}
          </button>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <h2
              className={cn(
                "min-w-0 flex-1 truncate text-sm font-semibold",
                peerDeleted ? "text-zinc-400" : "text-zinc-900",
              )}
            >
              {peerDisplayName}
            </h2>
            <button
              type="button"
              onClick={() =>
                incomingLiveShare
                  ? navigate(`/live?share=${encodeURIComponent(incomingLiveShare.id)}`)
                  : navigate("/live")
              }
              aria-label={
                incomingLiveShare
                  ? t(
                      incomingLiveShareFresh ? "live.openShareFrom" : "live.lastKnownFrom",
                      { name: incomingLiveShare.ownerUsername || t("chat.peerFallback") },
                    )
                  : t("live.nav")
              }
              title={
                incomingLiveShare
                  ? t(
                      incomingLiveShareFresh ? "live.openShareFrom" : "live.lastKnownFrom",
                      { name: incomingLiveShare.ownerUsername || t("chat.peerFallback") },
                    )
                  : t("live.nav")
              }
              className={cn(
                "hidden shrink-0 rounded-md p-1.5 hover:bg-zinc-100 md:inline-flex",
                incomingLiveShare
                  ? incomingLiveShareFresh
                    ? "text-emerald-600"
                    : "text-amber-600"
                  : "text-zinc-400",
              )}
            >
              <Radio className="h-4 w-4" aria-hidden />
            </button>
            {!isGroup && peer && !peerDeleted && blocked === null && !peerOnline && peerRelativeSeen ? (
              <span
                className="shrink-0 truncate text-[11px] font-normal text-zinc-400"
                title={t("time.lastSeen", { time: peerRelativeSeen })}
              >
                {peerRelativeSeen}
              </span>
            ) : null}
            {!isGroup && peer && !peerDeleted ? (
              <button
                type="button"
                onClick={() => {
                  setAliasDraft(peerAlias);
                  setAliasOpen(true);
                }}
                aria-label={t("chat.aliasChange")}
                title={t("chat.aliasTitle")}
                className="shrink-0 rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700"
              >
                <Pencil className="h-3 w-3" aria-hidden />
              </button>
            ) : null}
          </div>
          <p className="flex items-center gap-1.5 truncate text-xs text-zinc-500">
            {typingNames.length > 0 ? (
              <span className="text-accent-600">
                {isGroup && typingNames.length > 2
                  ? t("chat.typingMany", {
                      names: typingNames.slice(0, 2).join(", "),
                      count: typingNames.length - 2,
                    })
                  : t("chat.typing")}
              </span>
            ) : peerDeleted ? (
              <span>{t("chat.deletedAccount")}</span>
            ) : isGroup ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-accent-400" />
                {t("chat.members", { count: conversation.memberCount })}
                {conversation.autoDeleteAfterReadSeconds !== null
                  ? t("chat.autoDeleteSuffix", {
                      label: autoDeleteLabel(conversation.autoDeleteAfterReadSeconds),
                    })
                  : ""}
              </>
            ) : (
              <>
                <span
                  className={cn(
                    "h-1.5 w-1.5 rounded-full",
                    blocked
                      ? "bg-amber-400"
                      : peerOnline
                        ? "bg-emerald-500"
                        : "bg-zinc-300",
                  )}
                />
                {blocked
                  ? t(blocked === "me" ? "chat.blockedByMe" : "chat.blockedByPeer")
                  : peerOnline
                    ? t("chat.online")
                    : t("chat.offline")}
                {peer?.statusMessage ? ` · ${peer.statusMessage}` : ""}
                {conversation.autoDeleteAfterReadSeconds !== null
                  ? t("chat.autoDeleteSuffix", {
                      label: autoDeleteLabel(conversation.autoDeleteAfterReadSeconds),
                    })
                  : ""}
              </>
            )}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-0.5 md:hidden">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => muteMutation.mutate(!conversation.muted)}
            aria-label={t(conversation.muted ? "chat.muteOff" : "chat.muteOn")}
            aria-pressed={conversation.muted}
            disabled={muteMutation.isPending}
          >
            {conversation.muted ? (
              <BellOff className="h-4 w-4" aria-hidden />
            ) : (
              <Bell className="h-4 w-4" aria-hidden />
            )}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setSearchOpen((open) => !open)}
            aria-label={t("chat.searchLabel")}
            aria-pressed={searchOpen}
          >
            <Search className="h-4 w-4" aria-hidden />
          </Button>
          {canCall ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={() =>
                void beginCall("audio")
              }
              aria-label={t("chat.callAudio")}
            >
              <Phone className="h-4 w-4" aria-hidden />
            </Button>
          ) : null}
          {canCall && call.videoEnabled ? (
            <Button
              variant="ghost"
              size="icon"
              onClick={() =>
                void beginCall("video")
              }
              aria-label={t("chat.callVideo")}
            >
              <Video className="h-4 w-4" aria-hidden />
            </Button>
          ) : null}
        </div>

        <div className="hidden items-center gap-1 md:flex">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSearchOpen((open) => !open)}
          aria-label={t("chat.searchLabel")}
          aria-pressed={searchOpen}
          title={t("chat.searchTitle")}
        >
          <Search className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t("chat.searchButton")}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => muteMutation.mutate(!conversation.muted)}
          aria-label={t(conversation.muted ? "chat.muteOff" : "chat.muteOn")}
          disabled={muteMutation.isPending}
        >
          {conversation.muted ? (
            <BellOff className="h-4 w-4" aria-hidden />
          ) : (
            <Bell className="h-4 w-4" aria-hidden />
          )}
          <span className="hidden sm:inline">
            {t(conversation.muted ? "chat.mutedOn" : "chat.mutedOff")}
          </span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setAutoDeleteOpen(true)}
          aria-label={t("chat.autoDeleteLabel")}
          title={
            conversation.autoDeleteAfterReadSeconds === null
              ? t("chat.autoDeleteOff")
              : t("chat.autoDeleteSummary", {
                  label: autoDeleteLabel(conversation.autoDeleteAfterReadSeconds),
                })
          }
        >
          <Clock className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t("chat.autoDeleteButton")}</span>
        </Button>
        {isGroup ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSettingsOpen(true)}
            aria-label={t("chat.groupSettings")}
          >
            <Settings className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">{t("chat.groupSettings")}</span>
          </Button>
        ) : null}
        {isGroup && conversation.isAdmin ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setMembersOpen(true)}
            aria-label={t("chat.addMembers")}
          >
            <UserPlus className="h-4 w-4" aria-hidden />
            <span className="hidden sm:inline">{t("chat.addMembers")}</span>
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setGalleryOpen(true)}
          aria-label={t("chat.mediaLabel")}
        >
          <Images className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t("chat.mediaButton")}</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setSafetyOpen(true)}
          aria-label={t("chat.safetyButton")}
          disabled={!safety}
        >
          <ShieldCheck className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">{t("chat.safetyButton")}</span>
        </Button>
        {canCall ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void beginCall("audio")
            }
            aria-label={t("chat.callAudio")}
            title={t("chat.callAudio")}
          >
            <Phone className="h-4 w-4" aria-hidden />
          </Button>
        ) : null}
        {canCall && call.videoEnabled ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void beginCall("video")
            }
            aria-label={t("chat.callVideo")}
            title={t("chat.callVideo")}
          >
            <Video className="h-4 w-4" aria-hidden />
          </Button>
        ) : null}
        {!isGroup ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setCallHistoryOpen(true)}
            aria-label={t("chat.callHistory")}
            title={t("chat.callHistory")}
          >
            <History className="h-4 w-4" aria-hidden />
          </Button>
        ) : null}
        {connection !== "open" ? (
          <span className="rounded-full bg-amber-50 px-2 py-1 text-[11px] text-amber-700">
            {t("chat.connecting")}
          </span>
        ) : null}
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="md:hidden"
          onClick={() => setActionsOpen((open) => !open)}
          aria-label={t("chat.moreActions")}
          aria-expanded={actionsOpen}
          title={t("chat.moreActions")}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </header>

      {callNotice ? (
        <div className="border-b border-zinc-200 bg-white px-4 py-2">
          <Alert>{callNotice}</Alert>
        </div>
      ) : null}

      {actionsOpen ? (
        <div className="relative z-40 border-b border-zinc-200 bg-white px-2 py-1 md:hidden">
          <button
            type="button"
            className="fixed inset-0 cursor-default"
            aria-label={t("chat.close")}
            onClick={() => setActionsOpen(false)}
          />
          <div className="relative grid grid-cols-2 gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => {
                setAutoDeleteOpen(true);
                setActionsOpen(false);
              }}
            >
              <Clock className="h-4 w-4" aria-hidden />
              {t("chat.autoDeleteButton")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => {
                setGalleryOpen(true);
                setActionsOpen(false);
              }}
            >
              <Images className="h-4 w-4" aria-hidden />
              {t("chat.mediaButton")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="justify-start"
              onClick={() => {
                setSafetyOpen(true);
                setActionsOpen(false);
              }}
              disabled={!safety}
            >
              <ShieldCheck className="h-4 w-4" aria-hidden />
              {t("chat.safetyButton")}
            </Button>
            {isGroup ? (
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => {
                  setSettingsOpen(true);
                  setActionsOpen(false);
                }}
              >
                <Settings className="h-4 w-4" aria-hidden />
                {t("chat.groupSettings")}
              </Button>
            ) : null}
            {isGroup && conversation.isAdmin ? (
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => {
                  setMembersOpen(true);
                  setActionsOpen(false);
                }}
              >
                <UserPlus className="h-4 w-4" aria-hidden />
                {t("chat.addMembers")}
              </Button>
            ) : null}
            {!isGroup ? (
              <Button
                variant="ghost"
                size="sm"
                className="justify-start"
                onClick={() => {
                  setCallHistoryOpen(true);
                  setActionsOpen(false);
                }}
              >
                <History className="h-4 w-4" aria-hidden />
                {t("chat.callHistory")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {searchOpen ? (
        <div className="border-b border-zinc-200 bg-zinc-50 px-3 py-2 md:px-5">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-zinc-400" aria-hidden />
            <input
              autoFocus
              aria-label={t("chat.searchInput")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setSearchOpen(false);
              }}
              placeholder={t("chat.searchPlaceholder")}
              className="h-9 flex-1 rounded-lg border border-zinc-200 bg-white px-3 text-sm outline-none focus:border-accent-400"
            />
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setSearchOpen(false)}
              aria-label={t("chat.searchClose")}
            >
              <X className="h-4 w-4" aria-hidden />
            </Button>
          </div>
          {searchQuery.trim().length > 0 ? (
            <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-zinc-200 bg-white">
              {searchPending ? (
                <p className="px-3 py-2 text-xs text-zinc-500">{t("chat.searching")}</p>
              ) : searchResults.length === 0 ? (
                <p className="px-3 py-2 text-xs text-zinc-500">
                  {t("chat.searchEmpty")}
                </p>
              ) : (
                <ul className="divide-y divide-zinc-100">
                  {searchResults.map((row) => (
                    <li key={row.id}>
                      <button
                        type="button"
                        onClick={() =>
                          setSearchParams({ anchor: row.id }, { replace: true })
                        }
                        className="w-full px-3 py-2 text-left hover:bg-zinc-50"
                      >
                        <span className="block text-[11px] text-zinc-400">
                          {formatRelativeTime(row.createdAt, Date.now(), locale)}
                        </span>
                        <span className="line-clamp-2 block text-xs text-zinc-700">
                          {row.text}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <p className="mt-1 text-[11px] text-zinc-500">
              {t("chat.searchLocalHint")}
            </p>
          )}
        </div>
      ) : null}

      <Dialog
        open={callTargetsOpen}
        onClose={() => setCallTargetsOpen(false)}
        title={t("call.targetTitle")}
      >
        <p className="text-xs text-zinc-500">{t("call.targetNote")}</p>
        <ul className="mt-3 space-y-2">
          {callTargets.map((target) => (
            <li key={target.id}>
              <Button
                variant="outline"
                className="w-full justify-start"
                onClick={() => {
                  setCallTargetsOpen(false);
                  void call.startCall({
                    conversationId: conversation.id,
                    peerUserId: peer?.id ?? "",
                    peerLabel: peer?.username ? `@${peer.username}` : t("chat.peerFallback"),
                    media: callTargetMedia,
                    targetDeviceId: target.id,
                  });
                }}
              >
                <Phone className="h-4 w-4" aria-hidden />
                <span className="truncate">{target.name}</span>
                <span className="ml-auto shrink-0 text-[11px] text-zinc-500">
                  {target.online
                    ? t("call.targetOnline")
                    : target.nativePush
                      ? t("call.targetPush")
                      : t("call.targetWebPush")} · {platformLabel(target.platform)}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      </Dialog>

      <Dialog open={aliasOpen} onClose={() => setAliasOpen(false)} title={t("chat.aliasDialogTitle")}>
        <p className="text-xs text-zinc-500">
          {t("chat.aliasDialogHint")}
        </p>
        <input
          aria-label={t("chat.aliasInput")}
          value={aliasDraft}
          onChange={(event) => setAliasDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !peer) return;
            saveAlias(peer.id, aliasDraft);
            setAliasOpen(false);
          }}
          maxLength={40}
          placeholder={peerName}
          className="mt-3 h-10 w-full rounded-lg border border-zinc-200 px-3 text-sm outline-none focus:border-accent-400"
        />
        <div className="mt-4 flex justify-end gap-2">
          {peerAlias ? (
            <Button
              variant="ghost"
              onClick={() => {
                if (peer) saveAlias(peer.id, "");
                setAliasOpen(false);
              }}
            >
              {t("chat.aliasClear")}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => setAliasOpen(false)}>
            {t("chat.cancel")}
          </Button>
          <Button
            onClick={() => {
              if (peer) saveAlias(peer.id, aliasDraft);
              setAliasOpen(false);
            }}
          >
            {t("chat.save")}
          </Button>
        </div>
      </Dialog>

      {outbox.length > 0 ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" aria-hidden />
            {t("chat.outboxPending", { count: outbox.length })}
          </span>
          <Button size="sm" variant="outline" onClick={() => void flushOutbox()}>
            {t("chat.outboxRetry")}
          </Button>
        </div>
      ) : null}

      {safetyChanged ? (
        <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4" aria-hidden />
            {isGroup
              ? t("chat.safetyChangedGroup")
              : t("chat.safetyChangedDirect")}
          </span>
          <Button size="sm" variant="outline" onClick={acknowledgeSafetyChange}>
            {t("chat.confirm")}
          </Button>
        </div>
      ) : null}

      <div
        className="flex-1 overflow-y-auto px-3 py-4 md:px-6"
        aria-live="polite"
        onDragOver={(event) => {
          if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
        }}
        onDrop={handleAttachmentDrop}
      >
        {messagesQuery.hasNextPage ? (
          <div className="mb-3 flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void messagesQuery.fetchNextPage()}
              disabled={messagesQuery.isFetchingNextPage}
            >
              {messagesQuery.isFetchingNextPage ? <Spinner /> : null}
              {t("chat.loadPrevious")}
            </Button>
          </div>
        ) : null}

        {pinnedMessages.length > 0 ? (
          <div className="mb-3 rounded-lg border border-accent-200 bg-accent-50/60 px-3 py-2">
            <p className="flex items-center gap-1.5 text-[11px] font-medium text-accent-700">
              <Pin className="h-3.5 w-3.5" aria-hidden />
              {t("chat.pinnedTitle", { count: pinnedMessages.length })}
            </p>
            <ul className="mt-1 space-y-0.5">
              {pinnedMessages.slice(0, 3).map((message) => (
                <li key={message.id}>
                  <button
                    type="button"
                    onClick={() => jumpToMessage(message.id)}
                    className="w-full truncate text-left text-xs text-zinc-700 hover:underline"
                  >
                    {pinnedTexts[message.id] ?? t("chat.pinnedFallback")}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {recoveredAt ? (
          <div className="pb-3">
            <Alert>
              <span className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>
                  {t("chat.recoveryNotice", {
                    time: new Date(recoveredAt).toLocaleString(
                      locale === "en" ? "en-US" : "ko-KR",
                    ),
                  })}
                </span>
              </span>
            </Alert>
          </div>
        ) : null}

        {inaccessibleCount > 0 ? (
          <div className="pb-3">
            <Alert>
              <span className="flex items-center justify-between gap-3">
                <span className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>
                    {t("chat.oldMessagesUnavailable", { count: inaccessibleCount })}
                    {historySharingEnabled ? ` ${t("chat.historyShareHint")}` : ""}
                  </span>
                </span>
                {historySharingEnabled ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    onClick={requestHistorySyncOnce}
                  >
                    {t("chat.historyShareRetry")}
                  </Button>
                ) : null}
              </span>
            </Alert>
          </div>
        ) : null}

        {messagesQuery.isLoading ? (
          <p className="py-10 text-center text-sm text-zinc-500">{t("chat.loading")}</p>
        ) : messagesQuery.isError ? (
          <Alert variant="error">
            <span className="flex items-center justify-between gap-3">
              {t("chat.loadFailed")}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void messagesQuery.refetch()}
              >
                {t("chat.retry")}
              </Button>
            </span>
          </Alert>
        ) : chronological.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-sm text-zinc-500">
            <p>{t("chat.firstTitle")}</p>
            <p className="text-xs">{t("chat.firstHint")}</p>
          </div>
        ) : (
          <div className="space-y-4">
            {dayGroups.map((group) => (
              <div key={group.day} className="space-y-2">
                <div className="flex items-center gap-3 py-1 text-[11px] text-zinc-400">
                  <span className="h-px flex-1 bg-zinc-200" />
                  {group.day}
                  <span className="h-px flex-1 bg-zinc-200" />
                </div>
                {group.items.map((message) => (
                  <Fragment key={message.id}>
                    {message.id === firstUnreadId ? (
                      <div className="flex items-center gap-3 py-1 text-[11px] font-medium text-accent-600">
                        <span className="h-px flex-1 bg-accent-200" />
                        {t("chat.unreadDivider")}
                        <span className="h-px flex-1 bg-accent-200" />
                      </div>
                    ) : null}
                    <div
                      id={`message-${message.id}`}
                      data-highlighted={highlightId === message.id ? "true" : undefined}
                      className={cn(
                        "scroll-mt-24 rounded-2xl transition-shadow",
                        highlightId === message.id &&
                          "ring-2 ring-accent-400 ring-offset-2",
                      )}
                    >
                      <MessageBubble
                        message={message}
                        identity={identity}
                        own={message.senderUserId === currentUserId}
                        senderName={senderLabel(message.senderUserId)}
                        deviceLabel={deviceLabelFor(message)}
                        readLabel={
                          message.senderUserId === currentUserId
                            ? readMetaFor(message)?.label
                            : undefined
                        }
                        readDetail={
                          message.senderUserId === currentUserId
                            ? readMetaFor(message)?.detail
                            : undefined
                        }
                        renderMessage={editsByTarget.get(message.id)}
                        mapTileUrl={mapTileUrl}
                        edited={editsByTarget.has(message.id)}
                        replyTarget={replyTargetFor(message)}
                        replyTargetName={
                          replyTargetFor(message)
                            ? senderLabel(replyTargetFor(message)?.senderUserId ?? "")
                            : undefined
                        }
                        reactions={reactionsFor(message.id)}
                        onReact={(target, emoji) => void reactTo(target, emoji)}
                        pinned={message.pinned}
                        onTogglePin={(target) =>
                          pinMutation.mutate({
                            messageId: target.id,
                            pinned: !target.pinned,
                          })
                        }
                        onJumpToTarget={(targetId) =>
                          setSearchParams({ anchor: targetId }, { replace: true })
                        }
                        viewOnceLocked={isViewOnceLocked({
                          viewOnce: message.viewOnce,
                          own: message.senderUserId === currentUserId,
                          opened: openedViewOnce.has(message.id),
                        })}
                        onOpenViewOnce={(target) => void openViewOnce(target)}
                        mentionNames={mentionNames}
                        mentionUser={currentUsername}
                        onReply={(target, text) => {
                          setEditing(null);
                          setReplyTarget({ message: target, text });
                        }}
                        onEdit={(target, text) => {
                          setEditing({ messageId: target.id, text });
                          setDraft(text);
                          setReplyTarget(null);
                          clearAttachment();
                        }}
                        onDelete={(target) => setDeleteTarget(target)}
                      />
                    </div>
                  </Fragment>
                ))}
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {firstUnreadId ? (
        <div className="flex justify-center bg-white pb-1">
          <Button variant="outline" size="sm" onClick={() => jumpToMessage(firstUnreadId)}>
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
            {t("chat.jumpToNew")}
          </Button>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="border-t border-zinc-200 bg-white px-3 py-3 md:px-5"
      >
        {sendError ? (
          <div className="mb-2">
            <Alert variant="error">
              <span className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4" aria-hidden />
                  {sendError}
                </span>
                {pendingRef.current ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const pending = pendingRef.current;
                      if (pending) void deliver(pending);
                    }}
                  >
                    {t("chat.retry")}
                  </Button>
                ) : null}
              </span>
            </Alert>
          </div>
        ) : null}

        {editing ? (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-accent-400/40 bg-accent-50 px-3 py-2">
            <Pencil className="mt-0.5 h-4 w-4 shrink-0 text-accent-700" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-medium text-accent-700">
                {t("chat.editing")}
              </span>
              <span className="block truncate text-xs text-zinc-600">{editing.text}</span>
            </span>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setDraft("");
              }}
              aria-label={t("chat.editCancel")}
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : replyTarget ? (
          <div className="mb-2 flex items-start gap-2 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2">
            <Reply className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-[11px] font-medium text-zinc-600">
                {t("chat.replyTo", { name: senderLabel(replyTarget.message.senderUserId) })}
              </span>
              <span className="block truncate text-xs text-zinc-500">
                {replyTarget.text || t("chat.attachmentLabel")}
              </span>
            </span>
            <button
              type="button"
              onClick={() => setReplyTarget(null)}
              aria-label={t("chat.replyCancel")}
              className="rounded-md p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}

        {recordingSeconds !== null ? (
          <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2">
            <span className="flex items-center gap-1.5 text-sm font-medium text-red-700">
              <span className="h-2 w-2 animate-pulse rounded-full bg-red-600" aria-hidden />
              {t("chat.recording", { time: formatDuration(recordingSeconds) })}
            </span>
            <span className="text-[11px] text-red-600">
              {t("chat.recordingMax", { time: formatDuration(MAX_VOICE_SECONDS) })}
            </span>
            <span className="ml-auto flex items-center gap-1">
              <Button type="button" size="sm" variant="outline" onClick={cancelRecording}>
                {t("chat.cancel")}
              </Button>
              <Button type="button" size="sm" onClick={stopRecording}>
                {t("chat.done")}
              </Button>
            </span>
          </div>
        ) : null}

        {attachments.length > 0 || attachmentError ? (
          <div className="mb-2 space-y-1">
            {attachments.map((item, index) => (
              <div
                key={item.id}
                className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2"
              >
                <div className="flex items-center gap-2">
                  <Paperclip className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden />
                  <input
                    value={item.name}
                    onChange={(event) => renameAttachment(item.id, event.target.value)}
                    aria-label={
                      attachments.length > 1 ? t("chat.fileNameIndexed", { index: index + 1 }) : t("chat.fileName")
                    }
                    maxLength={ATTACHMENT_NAME_MAX}
                    className="min-w-0 flex-1 truncate bg-transparent text-sm text-zinc-800 focus:outline-none"
                  />
                  <span className="shrink-0 text-xs text-zinc-500">
                    {formatBytes(item.file.size)}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeAttachment(item.id)}
                    aria-label={t("chat.removeAttachment", { index: index + 1 })}
                    className="rounded-md p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                {isTemporaryFileName(item.file.name) ? (
                  <p className="mt-1 text-[11px] text-zinc-500">
                    {t("chat.renameNotice")}
                  </p>
                ) : null}
              </div>
            ))}
            {attachments.length > 1 ? (
              <p className="text-[11px] text-zinc-500">
                {t("chat.attachmentsNote", { count: attachments.length })}
              </p>
            ) : null}
            {attachmentError ? (
              <p className="mt-1 text-xs text-red-600">{attachmentError}</p>
            ) : null}
          </div>
        ) : null}

        {peerDeleted ? (
          <p className="py-2 text-center text-sm text-zinc-500">
            {t("chat.peerDeletedNotice")}
          </p>
        ) : blocked ? (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3 text-center text-sm leading-relaxed text-amber-900">
            {blocked === "me"
              ? t("chat.blockedNoticeMe")
              : t("chat.blockedNoticePeer")}
          </div>
        ) : (
          <>
            {mentionOptions.length > 0 ? (
              <div className="mb-2 flex flex-wrap gap-1 rounded-lg border border-zinc-200 bg-white p-1.5 shadow-sm">
                {mentionOptions.map((name) => (
                  <button
                    key={name}
                    type="button"
                    onClick={() => insertMention(name)}
                    className="rounded-md px-2 py-1 text-xs font-medium text-accent-700 hover:bg-accent-50"
                  >
                    @{name}
                  </button>
                ))}
              </div>
            ) : null}
            {uploads.length > 0 ? (
              <div className="mb-2 space-y-1.5" data-testid="upload-tray">
                {uploads.map((upload) => (
                  <div
                    key={upload.id}
                    className="flex items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-[11px]"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-zinc-700">{upload.name}</p>
                      <div className="mt-1 h-1 w-full overflow-hidden rounded bg-zinc-200">
                        <div
                          className={cn(
                            "h-full transition-all",
                            upload.phase === "failed" ? "bg-rose-500" : "bg-accent-600",
                          )}
                          style={{ width: `${upload.percent}%` }}
                        />
                      </div>
                      <p
                        data-testid="upload-status"
                        className={cn(
                          "mt-0.5 truncate",
                          upload.phase === "failed" ? "text-rose-600" : "text-zinc-400",
                        )}
                      >
                        {upload.phase === "encrypting"
                          ? t("chat.uploadEncrypting")
                          : upload.phase === "uploading"
                            ? t("chat.uploadSending", { percent: upload.percent })
                            : upload.phase === "failed"
                              ? (upload.error ?? t("chat.uploadFailed"))
                              : t("chat.uploadCancelled")}
                      </p>
                    </div>
                    {upload.phase === "failed" || upload.phase === "cancelled" ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => void retryUpload(upload)}
                          disabled={sending}
                        >
                          {t("chat.retry")}
                        </Button>
                        <button
                          type="button"
                          onClick={() => removeUpload(upload.id)}
                          aria-label={t("chat.removeFromTray")}
                          className="text-zinc-400 hover:text-zinc-600"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => cancelUpload(upload.id)}
                      >
                        {t("chat.cancel")}
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            ) : null}
            {viewOnce ? (
              <p className="mb-1.5 flex items-center gap-1.5 rounded-lg bg-amber-50 px-2 py-1 text-[11px] text-amber-800">
                <EyeOff className="h-3 w-3" aria-hidden />
                {t("chat.viewOnceNote")}
              </p>
            ) : null}
            {draftUrl && !linkPreview && attachments.length === 0 ? (
              <button
                type="button"
                onClick={() => void loadLinkPreview(draftUrl)}
                disabled={linkPreviewBusy}
                className="mb-1.5 inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-600 hover:bg-zinc-50 disabled:opacity-50"
              >
                <Link2 className="h-3 w-3" aria-hidden />
                {linkPreviewBusy ? t("chat.linkPreviewLoading") : t("chat.linkPreviewTitle")}
              </button>
            ) : null}
            {linkPreview ? (
              <div className="mb-1.5 flex items-start gap-2 rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-[11px]">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-zinc-800">
                    {linkPreview.title ?? linkPreview.url}
                  </p>
                  <p className="truncate text-zinc-400">
                    {linkPreview.siteName ?? previewHost(linkPreview.url)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setLinkPreview(null)}
                  aria-label={t("chat.linkPreviewRemove")}
                  className="text-zinc-400 hover:text-zinc-600"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
            ) : null}
            {linkPreviewError ? (
              <p className="mb-1.5 text-[11px] text-rose-600">{linkPreviewError}</p>
            ) : null}
            {toolsOpen ? (
              <div className="mb-2 flex flex-wrap items-center gap-1.5 rounded-lg border border-zinc-200 bg-white p-1.5">
                {voiceSupported ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="justify-start"
                    onClick={() => {
                      setToolsOpen(false);
                      void startRecording();
                    }}
                    disabled={sending || editing !== null || recordingSeconds !== null}
                    aria-label={t("chat.voiceRecord")}
                  >
                    <Mic className="h-4 w-4" />
                    {t("chat.voiceRecord")}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-start"
                  onClick={() => {
                    setToolsOpen(false);
                    setLocationOpen(true);
                  }}
                  disabled={sending || editing !== null || recordingSeconds !== null}
                  aria-label={t("chat.locationShare")}
                >
                  <MapPin className="h-4 w-4" />
                  {t("chat.locationShare")}
                </Button>
                <Button
                  type="button"
                  variant={viewOnce ? "default" : "ghost"}
                  size="sm"
                  className="justify-start"
                  onClick={() => setViewOnce((value) => !value)}
                  disabled={sending || editing !== null || recordingSeconds !== null}
                  aria-pressed={viewOnce}
                  aria-label={t("chat.viewOnceToggle")}
                >
                  <EyeOff className="h-4 w-4" />
                  {t("chat.viewOnceToggle")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-start"
                  onClick={() => {
                    setToolsOpen(false);
                    fileInputRef.current?.click();
                  }}
                  disabled={sending || editing !== null}
                  aria-label={t("chat.attachFile")}
                >
                  <Paperclip className="h-4 w-4" />
                  {t("chat.attachFile")}
                </Button>
              </div>
            ) : null}
            <div className="flex items-end gap-2">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                aria-label={t("chat.pickFile")}
                onChange={handleAttachmentChange}
              />
              <Button
                type="button"
                variant={toolsOpen ? "default" : "ghost"}
                size="icon"
                onClick={() => setToolsOpen((open) => !open)}
                disabled={sending || editing !== null}
                aria-label={t("chat.moreTools")}
                aria-expanded={toolsOpen}
                title={t("chat.moreTools")}
              >
                <Plus className="h-4 w-4" />
              </Button>
              <Textarea
                ref={draftRef}
                id="message-input"
                rows={1}
                className="max-h-40 min-h-10"
                placeholder={
                  editing ? t("chat.placeholderEdit") : replyTarget ? t("chat.placeholderReply") : t("chat.inputLabel")
                }
                value={draft}
                onChange={(event) =>
                  handleDraftChange(event.target.value, event.target.selectionStart)
                }
                onPaste={handleAttachmentPaste}
                onKeyDown={handleKeyDown}
                aria-label={t("chat.inputLabel")}
              />
              <Button
                type="submit"
                size="icon"
                disabled={
                  sending ||
                  (editing ? !draft.trim() : !draft.trim() && attachments.length === 0)
                }
                aria-label={t(editing ? "chat.saveEdit" : "chat.send")}
              >
                {sending ? <Spinner /> : <Send className="h-4 w-4" />}
              </Button>
            </div>
          </>
        )}
        <p className="mt-1 text-[11px] text-zinc-400">
          {t("chat.enterHint")}
        </p>
      </form>

      <MediaGalleryDialog
        open={galleryOpen}
        onClose={() => setGalleryOpen(false)}
        messages={chronological}
        identity={identity}
        onJump={(messageId) => {
          setGalleryOpen(false);
          setSearchParams({ anchor: messageId }, { replace: true });
        }}
      />

      <LocationShareDialog
        open={locationOpen}
        onClose={() => setLocationOpen(false)}
        onSend={(location, map) => void sendLocation(location, map)}
        sending={sending}
        mapTileUrl={mapTileUrl}
      />

      <Dialog open={safetyOpen} onClose={() => setSafetyOpen(false)} title={t("chat.safetyTitle")}>
        <p className="text-sm leading-relaxed text-zinc-600">
          {isGroup
            ? t("chat.safetyGroupNote", { count: conversation.memberCount })
            : t("chat.safetyDirectNote", { name: peerName })}
        </p>
        {safety ? (
          <div
            data-testid="safety-number"
            className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-zinc-50 p-3 font-mono text-sm text-zinc-800"
          >
            {safety.groups.map((group, index) => (
              <span key={`${group}-${index}`}>{group}</span>
            ))}
          </div>
        ) : (
          <p className="mt-3 text-sm text-zinc-500">{t("chat.safetyLoading")}</p>
        )}
        <p className="mt-3 text-xs text-zinc-500">
          {t("chat.safetyWarning")}
        </p>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title={t("chat.deleteTitle")}
      >
        <p className="text-sm leading-relaxed text-zinc-600">
          {deleteTarget?.senderUserId === currentUserId
            ? t("chat.deleteRevokeNote")
            : t("chat.deleteMineNote")}
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => setDeleteTarget(null)}>
            {t("chat.cancel")}
          </Button>
          <Button
            variant="ghost"
            disabled={deleteMutation.isPending}
            onClick={() => {
              if (deleteTarget) {
                deleteMutation.mutate({ messageId: deleteTarget.id, scope: "me" });
              }
            }}
          >
            {deleteMutation.isPending ? <Spinner /> : null}
            {t("chat.deleteForMe")}
          </Button>
          {deleteTarget?.senderUserId === currentUserId ? (
            <Button
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (deleteTarget) {
                  deleteMutation.mutate({ messageId: deleteTarget.id, scope: "all" });
                }
              }}
            >
              {deleteMutation.isPending ? <Spinner /> : <Trash2 className="h-4 w-4" />}
              {t("chat.deleteForEveryone")}
            </Button>
          ) : null}
        </div>
      </Dialog>

      <AutoDeleteDialog
        open={autoDeleteOpen}
        onClose={() => setAutoDeleteOpen(false)}
        conversationId={conversation.id}
        initialSeconds={conversation.autoDeleteAfterReadSeconds}
        isGroup={isGroup}
        canEdit={!isGroup || conversation.isAdmin}
        onUpdated={() => {
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        }}
      />

      {!isGroup ? (
        <CallHistoryDialog
          open={callHistoryOpen}
          onClose={() => setCallHistoryOpen(false)}
          conversationId={conversation.id}
        />
      ) : null}

      {isGroup ? (
        <GroupSettingsDialog
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          conversationId={conversation.id}
          currentName={conversation.name ?? t("sidebar.group")}
          canRename={conversation.isAdmin}
          onUpdated={() => {
            void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          }}
          onLeft={() => {
            void queryClient.invalidateQueries({ queryKey: ["conversations"] });
            setSettingsOpen(false);
            onLeft();
          }}
        />
      ) : null}

      {isGroup ? (
        <GroupMembersDialog
          open={membersOpen}
          onClose={() => setMembersOpen(false)}
          conversationId={conversation.id}
          existingMemberIds={[
            currentUserId,
            ...conversation.members.map((member) => member.id),
          ]}
          onAdded={() => {
            void queryClient.invalidateQueries({ queryKey: ["conversations"] });
            void queryClient.invalidateQueries({
              queryKey: ["conversation-devices", conversation.id],
            });
          }}
        />
      ) : null}
    </section>
  );
}