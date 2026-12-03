import definePlugin, { PluginNative } from "@utils/types";
import { SelectedChannelStore, UserStore, VoiceStateStore } from "@webpack/common";
import Peer, { MediaConnection } from "peerjs";

const Native = VencordNative.pluginHelpers.P2PScreenShare as PluginNative<typeof import("./native")>;

let hostScreenPeer: Peer | null = null;
let hostCamPeer: Peer | null = null;
let scannerPeer: Peer | null = null;
let scanInterval: number | null = null;
let uiSyncInterval: number | null = null;

let localScreenStream: MediaStream | null = null;
let localCamStream: MediaStream | null = null;

const SCREEN_PREFIX = "vencord-p2p-screen-";
const CAM_PREFIX = "vencord-p2p-cam-";
const ICE_CONFIG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

const ICON_VOL_ON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
const ICON_VOL_OFF = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
const ICON_EYE = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;
const ICON_CAM = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M4 6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2H4Zm14.55 3.1a1 1 0 0 1 1.45.9v4a1 1 0 0 1-1.45.9L16 13.62v-3.24l2.55-1.28Z"/></svg>`;
const ICON_SCREEN = `<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M4 4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h6v2H7a1 1 0 1 0 0 2h10a1 1 0 1 0 0-2h-3v-2h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2H4Zm8.7 4.3a1 1 0 0 1 0 1.4l-1.3 1.3H15a1 1 0 1 1 0 2h-3.6l1.3 1.3a1 1 0 1 1-1.4 1.4l-3-3a1 1 0 0 1 0-1.4l3-3a1 1 0 0 1 1.4 0Z"/></svg>`;

interface DesktopSource {
    id: string;
    name: string;
    thumbnail: string;
}

interface ScreenPickerResult {
    sourceId: string;
    audioMode: string;
    width: number;
    height: number;
    fps: number;
}

interface CamPickerResult {
    cameraId: string;
    width: number;
    height: number;
    fps: number;
}

interface CallMember {
    id: string;
    name: string;
    avatarUrl: string;
}

interface LiveMemberInfo {
    id: string;
    name: string;
    screen: boolean;
    cam: boolean;
}

interface TileOverlay {
    container: HTMLDivElement;
    screenVideo: HTMLVideoElement;
    camVideo: HTMLVideoElement;
    volSlider: HTMLInputElement;
    setScreenStream: (stream: MediaStream | null) => void;
    setCamStream: (stream: MediaStream | null) => void;
    position: () => void;
    destroy: () => void;
}

interface WatchSession {
    target: { id: string; name: string; };
    overlay: TileOverlay;
    screenPeer: Peer | null;
    camPeer: Peer | null;
    hasScreen: boolean;
    hasCam: boolean;
    tryingScreen: boolean;
    tryingCam: boolean;
    reconnectTimer: number | null;
}

interface ViewerCallEntry {
    userId: string;
    kind: "screen" | "cam";
    call: MediaConnection;
}

const watchSessions = new Map<string, WatchSession>();
const activeViewerCalls = new Set<ViewerCallEntry>();
let localOverlay: TileOverlay | null = null;

function getAuthMetadata() {
    return {
        userId: UserStore.getCurrentUser()?.id || "",
        channelId: SelectedChannelStore.getVoiceChannelId() || ""
    };
}

function isUserInSameVoiceChannel(callerUserId?: string, callerChannelId?: string): boolean {
    if (!callerUserId || !callerChannelId) return false;

    const myChannelId = SelectedChannelStore.getVoiceChannelId();
    if (!myChannelId || callerChannelId !== myChannelId) return false;

    const voiceStates = VoiceStateStore.getVoiceStatesForChannel(myChannelId);
    if (!voiceStates) return false;

    return Object.values(voiceStates).some((state: any) => state.userId === callerUserId);
}

function pruneUnauthorizedViewers() {
    const myChannelId = SelectedChannelStore.getVoiceChannelId();
    const voiceStates = myChannelId ? VoiceStateStore.getVoiceStatesForChannel(myChannelId) : null;
    const validIds = new Set(voiceStates ? Object.values(voiceStates).map((s: any) => s.userId) : []);

    activeViewerCalls.forEach(entry => {
        if (!validIds.has(entry.userId)) {
            try { entry.call.close(); } catch { }
            activeViewerCalls.delete(entry);
        }
    });
}

function applyMaintainFramerate(call: MediaConnection) {
    const apply = () => {
        const pc = call.peerConnection;
        if (!pc) return;
        pc.getSenders().forEach(sender => {
            if (sender.track?.kind !== "video") return;
            try {
                const params = sender.getParameters();
                // @ts-ignore
                params.degradationPreference = "maintain-framerate";
                sender.setParameters(params).catch(() => { });
            } catch { }
        });
    };

    apply();
    window.setTimeout(apply, 1000);
}

function getCurrentCallMembers(): CallMember[] {
    const channelId = SelectedChannelStore.getVoiceChannelId();
    if (!channelId) return [];

    const currentUserId = UserStore.getCurrentUser()?.id;
    const voiceStates = VoiceStateStore.getVoiceStatesForChannel(channelId);
    if (!voiceStates) return [];

    return Object.values(voiceStates)
        .filter((state: any) => state.userId !== currentUserId)
        .map((state: any) => {
            const user = UserStore.getUser(state.userId);
            const name = user?.globalName || user?.username || state.userId;
            const avatarUrl = user?.getAvatarURL?.(undefined, 64) || "https://cdn.discordapp.com/embed/avatars/0.png";
            return { id: state.userId, name, avatarUrl };
        });
}

function findParticipantTile(targetId: string, targetName: string): HTMLElement | null {
    const callContainer = document.querySelector<HTMLElement>('div[class*="callContainer_"]');
    if (!callContainer) return null;

    const avatarImg = callContainer.querySelector<HTMLImageElement>(`img[src*="/${targetId}/"]`);
    if (avatarImg) {
        const outerTile = avatarImg.closest<HTMLElement>('div[class*="tile_"], div[class*="participant_"]');
        if (outerTile && outerTile.getBoundingClientRect().width >= 100) {
            return outerTile;
        }
    }

    const normalized = targetName.trim().toLowerCase();
    const tiles = Array.from(callContainer.querySelectorAll<HTMLElement>('div[class*="tile_"], div[class*="participant_"]'));
    for (const tile of tiles) {
        const rect = tile.getBoundingClientRect();
        if (rect.width < 100 || rect.height < 60) continue;

        const nameEl = tile.querySelector<HTMLElement>('[class*="overlayTitleText_"], [class*="title_"]');
        const text = (nameEl?.textContent || tile.textContent || "").trim().toLowerCase();
        if (text === normalized || text.includes(normalized)) {
            return tile;
        }
    }
    return null;
}

function probePeer(peerId: string): Promise<boolean> {
    return new Promise(resolve => {
        if (!scannerPeer || scannerPeer.destroyed || !scannerPeer.open) {
            return resolve(false);
        }

        let settled = false;
        const finish = (result: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            scannerPeer?.off("error", onPeerError);
            resolve(result);
        };

        const onPeerError = (err: any) => {
            if (err?.type === "peer-unavailable" && String(err?.message || "").includes(peerId)) {
                finish(false);
            }
        };

        scannerPeer.on("error", onPeerError);

        const timer = window.setTimeout(() => {
            try { conn.close(); } catch { }
            finish(false);
        }, 4500);

        const conn = scannerPeer.connect(peerId, { reliable: false, metadata: getAuthMetadata() });
        conn.on("open", () => {
            try { conn.close(); } catch { }
            finish(true);
        });
        conn.on("error", () => finish(false));
    });
}

function openWatchPicker(members: CallMember[]): Promise<{ id: string; name: string; } | null> {
    return new Promise(resolve => {
        const backdrop = document.createElement("div");
        Object.assign(backdrop.style, {
            position: "fixed",
            inset: "0",
            backgroundColor: "rgba(0, 0, 0, 0.75)",
            zIndex: "100000",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "sans-serif"
        });

        const modal = document.createElement("div");
        Object.assign(modal.style, {
            backgroundColor: "#2b2d31",
            color: "#dbdee1",
            padding: "16px",
            borderRadius: "8px",
            width: "400px",
            maxWidth: "90vw",
            maxHeight: "80vh",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            boxShadow: "0 8px 24px rgba(0,0,0,0.6)"
        });

        const header = document.createElement("div");
        header.style.display = "flex";
        header.style.justifyContent = "space-between";
        header.style.alignItems = "center";
        header.innerHTML = `<strong style="font-size:15px;">Assistir na call</strong>`;

        const closeBtn = document.createElement("button");
        closeBtn.textContent = "Fechar";
        Object.assign(closeBtn.style, {
            background: "#da373c",
            color: "white",
            border: "none",
            padding: "5px 10px",
            borderRadius: "4px",
            cursor: "pointer"
        });
        closeBtn.onclick = () => {
            backdrop.remove();
            resolve(null);
        };
        header.appendChild(closeBtn);

        const list = document.createElement("div");
        Object.assign(list.style, {
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            overflowY: "auto",
            maxHeight: "300px"
        });

        if (members.length === 0) {
            list.innerHTML = `<div style="font-size:12px; color:#949ba4; text-align:center; padding:12px 0;">Nenhum amigo encontrado na sua call atual.</div>`;
        } else {
            members.forEach(member => {
                const row = document.createElement("div");
                Object.assign(row.style, {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    backgroundColor: "#1e1f22",
                    padding: "8px 10px",
                    borderRadius: "6px",
                    cursor: "pointer",
                    border: "1px solid transparent"
                });

                row.onmouseenter = () => { row.style.borderColor = "#23a559"; };
                row.onmouseleave = () => { row.style.borderColor = "transparent"; };

                row.innerHTML = `
                    <div style="display:flex; align-items:center; gap:10px; overflow:hidden;">
                        <img src="${member.avatarUrl}" style="width:32px; height:32px; border-radius:50%; object-fit:cover;" />
                        <span style="font-size:13px; font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${member.name}</span>
                    </div>
                    <span style="background:#23a559; color:white; font-size:11px; padding:4px 8px; border-radius:4px;">Assistir</span>
                `;

                row.onclick = () => {
                    backdrop.remove();
                    resolve({ id: member.id, name: member.name });
                };

                list.appendChild(row);
            });
        }

        const manualBar = document.createElement("div");
        Object.assign(manualBar.style, {
            display: "flex",
            gap: "6px",
            borderTop: "1px solid #3f4147",
            paddingTop: "10px"
        });

        const manualInput = document.createElement("input");
        manualInput.placeholder = "Ou cole o ID manualmente...";
        Object.assign(manualInput.style, {
            flex: "1",
            backgroundColor: "#1e1f22",
            color: "#dbdee1",
            border: "1px solid #3f4147",
            borderRadius: "4px",
            padding: "6px 8px",
            fontSize: "12px"
        });

        const manualBtn = document.createElement("button");
        manualBtn.textContent = "Conectar";
        Object.assign(manualBtn.style, {
            background: "#5865f2",
            color: "white",
            border: "none",
            padding: "6px 10px",
            borderRadius: "4px",
            cursor: "pointer",
            fontSize: "12px"
        });

        manualBtn.onclick = () => {
            const id = manualInput.value.trim();
            if (!id) return;
            backdrop.remove();
            resolve({ id, name: id });
        };

        manualBar.append(manualInput, manualBtn);
        modal.append(header, list, manualBar);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);
    });
}

async function openScreenPicker(sources: DesktopSource[], title = "Compartilhar Tela"): Promise<ScreenPickerResult | null> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter(d => d.kind === "audioinput");

    return new Promise(resolve => {
        const backdrop = document.createElement("div");
        Object.assign(backdrop.style, {
            position: "fixed",
            inset: "0",
            backgroundColor: "rgba(0, 0, 0, 0.75)",
            zIndex: "100000",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "sans-serif"
        });

        const modal = document.createElement("div");
        Object.assign(modal.style, {
            backgroundColor: "#2b2d31",
            color: "#dbdee1",
            padding: "16px",
            borderRadius: "8px",
            width: "700px",
            maxWidth: "90vw",
            maxHeight: "85vh",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            boxShadow: "0 8px 24px rgba(0,0,0,0.6)"
        });

        const selectStyle = {
            backgroundColor: "#1e1f22",
            color: "#dbdee1",
            border: "1px solid #3f4147",
            padding: "6px",
            borderRadius: "4px",
            minWidth: "0",
            maxWidth: "100%",
            textOverflow: "ellipsis",
            overflow: "hidden"
        };

        const header = document.createElement("div");
        header.style.display = "flex";
        header.style.justifyContent = "space-between";
        header.style.alignItems = "center";
        header.innerHTML = `<strong style="font-size:16px;">${title}</strong>`;

        const closeBtn = document.createElement("button");
        closeBtn.textContent = "Cancelar";
        Object.assign(closeBtn.style, {
            background: "#da373c",
            color: "white",
            border: "none",
            padding: "6px 12px",
            borderRadius: "4px",
            cursor: "pointer"
        });
        closeBtn.onclick = () => {
            backdrop.remove();
            resolve(null);
        };
        header.appendChild(closeBtn);

        const audioBar = document.createElement("div");
        Object.assign(audioBar.style, {
            display: "flex",
            alignItems: "center",
            gap: "8px",
            fontSize: "13px",
            width: "100%",
            overflow: "hidden"
        });

        const audioSelect = document.createElement("select");
        Object.assign(audioSelect.style, selectStyle, { flex: "1" });
        audioSelect.innerHTML = `
            <option value="system">Áudio do Sistema (Tudo)</option>
            <option value="none">Sem áudio</option>
            ${audioInputs.map(d => `<option value="${d.deviceId}">${d.label || "Entrada de Áudio"}</option>`).join("")}
        `;
        audioBar.innerHTML = `<span style="flex-shrink:0; width:68px;">Áudio:</span>`;
        audioBar.appendChild(audioSelect);

        const qualityBar = document.createElement("div");
        Object.assign(qualityBar.style, {
            display: "flex",
            alignItems: "center",
            gap: "8px",
            fontSize: "13px",
            width: "100%"
        });

        const resSelect = document.createElement("select");
        Object.assign(resSelect.style, selectStyle, { flex: "1" });
        resSelect.innerHTML = `
            <option value="1280x720">720p (HD - Mais leve)</option>
            <option value="1920x1080" selected>1080p (Full HD)</option>
            <option value="2560x1440">1440p (2K)</option>
        `;

        const fpsSelect = document.createElement("select");
        Object.assign(fpsSelect.style, selectStyle, { width: "120px", flexShrink: "0" });
        fpsSelect.innerHTML = `
            <option value="15">15 FPS</option>
            <option value="30" selected>30 FPS</option>
            <option value="60">60 FPS</option>
        `;

        const resLabel = document.createElement("span");
        resLabel.textContent = "Qualidade:";
        Object.assign(resLabel.style, { flexShrink: "0", width: "68px" });
        qualityBar.append(resLabel, resSelect, fpsSelect);

        const grid = document.createElement("div");
        Object.assign(grid.style, {
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
            gap: "12px",
            overflowY: "auto",
            paddingRight: "4px"
        });

        sources.forEach(source => {
            const card = document.createElement("div");
            Object.assign(card.style, {
                backgroundColor: "#1e1f22",
                borderRadius: "6px",
                padding: "8px",
                cursor: "pointer",
                display: "flex",
                flexDirection: "column",
                gap: "6px",
                border: "2px solid transparent"
            });

            card.onmouseenter = () => { card.style.borderColor = "#5865f2"; };
            card.onmouseleave = () => { card.style.borderColor = "transparent"; };

            card.innerHTML = `
                <img src="${source.thumbnail}" style="width:100%; height:100px; object-fit:cover; border-radius:4px; background:black;" />
                <div style="font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${source.name}">${source.name}</div>
            `;

            card.onclick = () => {
                const [width, height] = resSelect.value.split("x").map(Number);
                const fps = Number(fpsSelect.value);
                const audioMode = audioSelect.value;

                backdrop.remove();
                resolve({ sourceId: source.id, audioMode, width, height, fps });
            };

            grid.appendChild(card);
        });

        modal.append(header, audioBar, qualityBar, grid);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);
    });
}

async function openCameraPicker(): Promise<CamPickerResult | null> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter(d => d.kind === "videoinput");

    return new Promise(resolve => {
        const backdrop = document.createElement("div");
        Object.assign(backdrop.style, {
            position: "fixed",
            inset: "0",
            backgroundColor: "rgba(0, 0, 0, 0.75)",
            zIndex: "100000",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontFamily: "sans-serif"
        });

        const modal = document.createElement("div");
        Object.assign(modal.style, {
            backgroundColor: "#2b2d31",
            color: "#dbdee1",
            padding: "16px",
            borderRadius: "8px",
            width: "420px",
            maxWidth: "90vw",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            boxShadow: "0 8px 24px rgba(0,0,0,0.6)"
        });

        const selectStyle = {
            backgroundColor: "#1e1f22",
            color: "#dbdee1",
            border: "1px solid #3f4147",
            padding: "7px",
            borderRadius: "4px",
            width: "100%"
        };

        modal.innerHTML = `<strong style="font-size:15px;">Ligar Câmera</strong>`;

        if (videoInputs.length === 0) {
            const msg = document.createElement("div");
            msg.textContent = "Nenhuma câmera encontrada neste PC.";
            msg.style.fontSize = "13px";
            msg.style.color = "#949ba4";

            const okBtn = document.createElement("button");
            okBtn.textContent = "Fechar";
            Object.assign(okBtn.style, { background: "#da373c", color: "white", border: "none", padding: "7px", borderRadius: "4px", cursor: "pointer" });
            okBtn.onclick = () => { backdrop.remove(); resolve(null); };

            modal.append(msg, okBtn);
            backdrop.appendChild(modal);
            document.body.appendChild(backdrop);
            return;
        }

        const camSelect = document.createElement("select");
        Object.assign(camSelect.style, selectStyle);
        camSelect.innerHTML = videoInputs.map(d => `<option value="${d.deviceId}">${d.label || "Câmera"}</option>`).join("");

        const qualitySelect = document.createElement("select");
        Object.assign(qualitySelect.style, selectStyle);
        qualitySelect.innerHTML = `
            <option value="640x360x30">360p 30 FPS (Leve)</option>
            <option value="1280x720x30" selected>720p 30 FPS (HD)</option>
            <option value="1920x1080x30">1080p 30 FPS (Full HD)</option>
        `;

        const btnRow = document.createElement("div");
        btnRow.style.display = "flex";
        btnRow.style.justifyContent = "flex-end";
        btnRow.style.gap = "8px";

        const cancelBtn = document.createElement("button");
        cancelBtn.textContent = "Cancelar";
        Object.assign(cancelBtn.style, { background: "#4e5058", color: "white", border: "none", padding: "7px 12px", borderRadius: "4px", cursor: "pointer" });
        cancelBtn.onclick = () => { backdrop.remove(); resolve(null); };

        const startBtn = document.createElement("button");
        startBtn.textContent = "Ligar Câmera";
        Object.assign(startBtn.style, { background: "#5865f2", color: "white", border: "none", padding: "7px 14px", borderRadius: "4px", cursor: "pointer", fontWeight: "500" });
        startBtn.onclick = () => {
            const [width, height, fps] = qualitySelect.value.split("x").map(Number);
            backdrop.remove();
            resolve({ cameraId: camSelect.value, width, height, fps });
        };

        btnRow.append(cancelBtn, startBtn);
        modal.append(camSelect, qualitySelect, btnRow);
        backdrop.appendChild(modal);
        document.body.appendChild(backdrop);
    });
}

async function captureScreen(selection: ScreenPickerResult): Promise<MediaStream> {
    const { sourceId, audioMode, width, height, fps } = selection;

    const videoConstraints = {
        // @ts-ignore
        mandatory: {
            chromeMediaSource: "desktop",
            chromeMediaSourceId: sourceId,
            maxWidth: width,
            maxHeight: height,
            maxFrameRate: fps
        }
    };

    let stream: MediaStream;

    if (audioMode === "system") {
        stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                // @ts-ignore
                mandatory: { chromeMediaSource: "desktop" }
            },
            video: videoConstraints
        });
    } else {
        const videoStream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });

        if (audioMode === "none") {
            stream = videoStream;
        } else {
            const audioStream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    deviceId: { exact: audioMode },
                    echoCancellation: false,
                    noiseSuppression: false,
                    autoGainControl: false
                },
                video: false
            });
            stream = new MediaStream([...videoStream.getVideoTracks(), ...audioStream.getAudioTracks()]);
        }
    }

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack && "contentHint" in videoTrack) {
        videoTrack.contentHint = fps >= 60 ? "motion" : "detail";
    }

    return stream;
}

function createDummyStream(): MediaStream {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const videoTrack = canvas.captureStream().getVideoTracks()[0];

    const audioCtx = new AudioContext();
    const dst = audioCtx.createMediaStreamDestination();
    const audioTrack = dst.stream.getAudioTracks()[0];
    audioTrack.enabled = false;

    return new MediaStream([videoTrack, audioTrack]);
}

function restoreDiscordVoiceButtons() {
    document.querySelectorAll("[data-p2p-injected]").forEach(el => el.remove());
    document.querySelectorAll<HTMLElement>("[data-p2p-hidden]").forEach(el => {
        el.style.display = "";
        el.removeAttribute("data-p2p-hidden");
    });
}

function openStreamActionMenu(anchorEl: HTMLElement, onSwitch: () => void, onStop: () => void) {
    document.getElementById("p2p-stream-action-menu")?.remove();

    const rect = anchorEl.getBoundingClientRect();
    const menu = document.createElement("div");
    menu.id = "p2p-stream-action-menu";
    Object.assign(menu.style, {
        position: "fixed",
        left: `${rect.left}px`,
        bottom: `${window.innerHeight - rect.top + 8}px`,
        backgroundColor: "#111214",
        border: "1px solid #2b2d31",
        borderRadius: "6px",
        padding: "6px",
        display: "flex",
        flexDirection: "column",
        gap: "4px",
        minWidth: "170px",
        zIndex: "100001",
        boxShadow: "0 8px 20px rgba(0,0,0,0.65)",
        fontFamily: "sans-serif"
    });

    const closeMenu = () => {
        menu.remove();
        document.removeEventListener("mousedown", onOutsideClick);
    };

    const onOutsideClick = (ev: MouseEvent) => {
        if (!menu.contains(ev.target as Node) && !anchorEl.contains(ev.target as Node)) {
            closeMenu();
        }
    };

    const makeItem = (label: string, color: string, hoverBg: string, onClick: () => void) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = label;
        Object.assign(btn.style, {
            background: "transparent",
            color,
            border: "none",
            borderRadius: "4px",
            padding: "8px 10px",
            textAlign: "left",
            fontSize: "13px",
            fontWeight: "500",
            cursor: "pointer"
        });
        btn.onmouseenter = () => { btn.style.background = hoverBg; btn.style.color = "#ffffff"; };
        btn.onmouseleave = () => { btn.style.background = "transparent"; btn.style.color = color; };
        btn.onclick = e => {
            e.stopPropagation();
            closeMenu();
            onClick();
        };
        return btn;
    };

    menu.append(
        makeItem("⇄  Trocar tela", "#dbdee1", "#5865f2", onSwitch),
        makeItem("✕  Parar transmissão", "#f23f42", "#da373c", onStop)
    );

    document.body.appendChild(menu);
    window.setTimeout(() => document.addEventListener("mousedown", onOutsideClick), 0);
}

function removeSidebarLiveBadges() {
    document.querySelectorAll("[data-p2p-live-badge]").forEach(el => el.remove());
}

function syncSidebarLiveBadges(liveUsers: Map<string, string>) {
    const voiceUsers = Array.from(document.querySelectorAll<HTMLElement>('div[class*="voiceUser_"]'));

    for (const row of voiceUsers) {
        let isLive = false;

        for (const [id, name] of liveUsers.entries()) {
            if (row.querySelector(`[style*="/${id}/"]`) || row.querySelector(`img[src*="/${id}/"]`)) {
                isLive = true;
                break;
            }
            const nameEl = row.querySelector<HTMLElement>('[class*="username_"]');
            const text = (nameEl?.textContent || "").trim().toLowerCase();
            if (text && text === name.trim().toLowerCase()) {
                isLive = true;
                break;
            }
        }

        const existingBadge = row.querySelector<HTMLElement>("[data-p2p-live-badge]");
        if (isLive && !existingBadge) {
            const badge = document.createElement("span");
            badge.setAttribute("data-p2p-live-badge", "true");
            badge.textContent = "AO VIVO";
            Object.assign(badge.style, {
                backgroundColor: "#da373c",
                color: "#ffffff",
                fontSize: "10px",
                fontWeight: "700",
                padding: "1px 6px",
                borderRadius: "8px",
                marginLeft: "auto",
                marginRight: "6px",
                lineHeight: "14px",
                letterSpacing: "0.3px",
                flexShrink: "0",
                pointerEvents: "none"
            });

            const content = row.querySelector<HTMLElement>('div[class*="content_"]') || row;
            const icons = content.querySelector<HTMLElement>('div[class*="icons_"]');
            if (icons) {
                content.insertBefore(badge, icons);
            } else {
                content.appendChild(badge);
            }
        } else if (!isLive && existingBadge) {
            existingBadge.remove();
        }
    }
}

function createTileOverlay(
    targetId: string,
    targetName: string,
    isLocal: boolean,
    callbacks?: { onRefresh?: () => void; onClose?: () => void; }
): TileOverlay {
    const container = document.createElement("div");
    container.setAttribute("data-p2p-overlay-for", targetId);
    Object.assign(container.style, {
        display: "none",
        position: "fixed",
        overflow: "hidden",
        backgroundColor: "#000",
        borderRadius: "8px",
        fontFamily: "sans-serif",
        userSelect: "none",
        zIndex: "40",
        boxSizing: "border-box"
    });

    container.innerHTML = `
        <div style="position:absolute; top:10px; right:10px; z-index:12; background:#da373c; color:white; font-size:10px; font-weight:700; padding:3px 7px; border-radius:4px; letter-spacing:0.5px; pointer-events:none;">AO VIVO</div>

        <div class="p2p-paused-placeholder" style="display:none; position:absolute; inset:0; background:#111214; color:#b5bac1; flex-direction:column; align-items:center; justify-content:center; gap:8px; z-index:8; text-align:center; padding:12px;">
            <span style="font-size:12px; font-weight:600; color:#f2f3f5;">Prévia pausada (economizando GPU)</span>
            <button class="p2p-resume-preview-btn" style="background:#5865f2; color:white; border:none; border-radius:4px; padding:5px 10px; cursor:pointer; font-size:11px; font-weight:600;">Mostrar prévia</button>
        </div>

        <div style="position:relative; width:100%; height:100%; display:flex; align-items:center; justify-content:center; gap:4px; background:#000;">
            <video class="p2p-screen-video" autoplay playsinline muted title="Clique para focar • Duplo clique para expandir" style="display:none; flex:2; min-width:0; height:100%; object-fit:contain; background:#000; cursor:pointer;"></video>
            <video class="p2p-cam-video" autoplay playsinline muted title="Clique para focar • Duplo clique para expandir" style="display:none; flex:1; min-width:0; height:100%; object-fit:contain; background:#000; cursor:pointer;"></video>
        </div>

        <div class="p2p-video-controls" style="position:absolute; left:0; right:0; bottom:0; padding:24px 10px 8px 10px; background:linear-gradient(transparent, rgba(0,0,0,0.92)); display:flex; align-items:center; justify-content:space-between; gap:8px; opacity:0; transition:opacity 0.2s ease; z-index:15;">
            <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                <span class="p2p-streamer-name" style="background:rgba(0,0,0,0.65); color:white; font-size:12px; font-weight:600; padding:3px 7px; border-radius:4px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"></span>
                <span class="p2p-muted-hint" style="color:#b5bac1; font-size:11px; flex-shrink:0;">(Mutado)</span>
            </div>

            <div style="display:flex; align-items:center; gap:5px; flex-shrink:0;">
                <button class="p2p-toggle-preview-btn" title="Pausar/Mostrar prévia local (economiza GPU)" style="display:none; background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:12px;">👁</button>
                <button class="p2p-refresh-btn" title="Atualizar" style="background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:13px; line-height:1;">↻</button>
                <button class="p2p-mute-btn" title="Desmutar / Mutar" style="background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:5px 7px; cursor:pointer; display:flex; align-items:center; justify-content:center;">${ICON_VOL_OFF}</button>
                <input class="p2p-vol-slider" type="range" min="0" max="1" step="0.05" value="1" style="width:55px; accent-color:#5865f2; cursor:pointer;" />
                <button class="p2p-fit-btn" title="Ajustar / Preencher" style="background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:12px;">⊞</button>
                <button class="p2p-theater-btn" title="Expandir / Voltar ao card" style="background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:12px;">⤢</button>
                <button class="p2p-pip-btn" title="Pop-out" style="background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:12px;">⧉</button>
                <button class="p2p-fs-btn" title="Tela Cheia" style="background:rgba(255,255,255,0.16); color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:12px;">⛶</button>
                <button class="p2p-close-btn" title="Fechar transmissão" style="background:#da373c; color:white; border:none; border-radius:4px; padding:4px 7px; cursor:pointer; font-size:12px; font-weight:700;">✕</button>
            </div>
        </div>
    `;

    document.body.appendChild(container);

    const screenVideo = container.querySelector(".p2p-screen-video") as HTMLVideoElement;
    const camVideo = container.querySelector(".p2p-cam-video") as HTMLVideoElement;
    const videoControls = container.querySelector(".p2p-video-controls") as HTMLDivElement;
    const streamerNameEl = container.querySelector(".p2p-streamer-name") as HTMLSpanElement;
    const mutedHintEl = container.querySelector(".p2p-muted-hint") as HTMLSpanElement;
    const pausedPlaceholder = container.querySelector(".p2p-paused-placeholder") as HTMLDivElement;
    const resumePreviewBtn = container.querySelector(".p2p-resume-preview-btn") as HTMLButtonElement;

    const togglePreviewBtn = container.querySelector(".p2p-toggle-preview-btn") as HTMLButtonElement;
    const refreshBtn = container.querySelector(".p2p-refresh-btn") as HTMLButtonElement;
    const muteBtn = container.querySelector(".p2p-mute-btn") as HTMLButtonElement;
    const volSlider = container.querySelector(".p2p-vol-slider") as HTMLInputElement;
    const fitBtn = container.querySelector(".p2p-fit-btn") as HTMLButtonElement;
    const theaterBtn = container.querySelector(".p2p-theater-btn") as HTMLButtonElement;
    const pipBtn = container.querySelector(".p2p-pip-btn") as HTMLButtonElement;
    const fsBtn = container.querySelector(".p2p-fs-btn") as HTMLButtonElement;
    const closeBtn = container.querySelector(".p2p-close-btn") as HTMLButtonElement;

    streamerNameEl.textContent = targetName;

    let currentScreenStream: MediaStream | null = null;
    let currentCamStream: MediaStream | null = null;
    let isPreviewPaused = false;
    let focusedTile: "none" | "screen" | "cam" = "none";
    let isCoverMode = false;
    let isTheaterMode = false;
    let lastKnownRect: DOMRect | null = null;

    const syncMuteUI = () => {
        const isMuted = screenVideo.muted || screenVideo.volume === 0;
        muteBtn.style.display = isLocal ? "none" : "flex";
        volSlider.style.display = isLocal ? "none" : "block";
        refreshBtn.style.display = isLocal ? "none" : "inline-block";
        closeBtn.style.display = isLocal ? "none" : "inline-block";
        togglePreviewBtn.style.display = isLocal ? "inline-block" : "none";
        togglePreviewBtn.style.background = isPreviewPaused ? "#5865f2" : "rgba(255,255,255,0.16)";
        muteBtn.innerHTML = isMuted ? ICON_VOL_OFF : ICON_VOL_ON;
        mutedHintEl.style.display = !isLocal && isMuted ? "inline" : "none";
    };

    const applyLayout = () => {
        const hasScreen = Boolean(screenVideo.srcObject);
        const hasCam = Boolean(camVideo.srcObject);

        const fit = isCoverMode ? "cover" : "contain";
        screenVideo.style.objectFit = fit;
        camVideo.style.objectFit = fit;

        const resetTile = (el: HTMLVideoElement, flexVal: string) => {
            Object.assign(el.style, {
                position: "static",
                width: "auto",
                height: "100%",
                flex: flexVal,
                zIndex: "1",
                right: "auto",
                bottom: "auto",
                border: "none",
                boxShadow: "none"
            });
        };

        const setAsPip = (el: HTMLVideoElement) => {
            Object.assign(el.style, {
                position: "absolute",
                right: "10px",
                bottom: "44px",
                width: "28%",
                height: "auto",
                flex: "none",
                zIndex: "5",
                border: "2px solid rgba(255,255,255,0.25)",
                boxShadow: "0 4px 16px rgba(0,0,0,0.7)"
            });
        };

        if (hasScreen && hasCam) {
            if (focusedTile === "screen") {
                resetTile(screenVideo, "1");
                setAsPip(camVideo);
            } else if (focusedTile === "cam") {
                resetTile(camVideo, "1");
                setAsPip(screenVideo);
            } else {
                resetTile(screenVideo, "2");
                resetTile(camVideo, "1");
            }
        } else {
            focusedTile = "none";
            if (hasScreen) resetTile(screenVideo, "1");
            if (hasCam) resetTile(camVideo, "1");
        }
    };

    const renderStreams = () => {
        if (isLocal && isPreviewPaused) {
            screenVideo.srcObject = null;
            screenVideo.style.display = "none";
            camVideo.srcObject = null;
            camVideo.style.display = "none";
            pausedPlaceholder.style.display = "flex";
        } else {
            pausedPlaceholder.style.display = "none";
            screenVideo.srcObject = currentScreenStream;
            screenVideo.muted = true;
            screenVideo.volume = Number(volSlider.value);
            screenVideo.style.display = currentScreenStream ? "block" : "none";
            if (currentScreenStream) screenVideo.play().catch(() => { });

            camVideo.srcObject = currentCamStream;
            camVideo.muted = true;
            camVideo.style.display = currentCamStream ? "block" : "none";
            if (currentCamStream) camVideo.play().catch(() => { });
        }
        syncMuteUI();
        applyLayout();
        position();
    };

    const position = () => {
        if (!container.parentElement) document.body.appendChild(container);

        const voiceChannelId = SelectedChannelStore.getVoiceChannelId();
        const viewedChannelId = SelectedChannelStore.getChannelId();
        const hasAnyStream = Boolean(currentScreenStream || currentCamStream);

        if (!voiceChannelId || viewedChannelId !== voiceChannelId || !hasAnyStream) {
            lastKnownRect = null;
            container.style.display = "none";
            return;
        }

        const callContainer = document.querySelector<HTMLElement>('div[class*="callContainer_"]');
        if (!callContainer) {
            lastKnownRect = null;
            container.style.display = "none";
            return;
        }

        if (isTheaterMode) {
            const rect = callContainer.getBoundingClientRect();
            Object.assign(container.style, {
                top: `${rect.top + 8}px`,
                left: `${rect.left + 8}px`,
                width: `${rect.width - 16}px`,
                height: `${rect.height - 16}px`,
                zIndex: "60",
                display: "block"
            });
            return;
        }

        const tile = findParticipantTile(targetId, targetName);
        const rect = tile ? tile.getBoundingClientRect() : lastKnownRect;
        if (!rect) {
            container.style.display = "none";
            return;
        }

        lastKnownRect = rect;
        Object.assign(container.style, {
            top: `${rect.top}px`,
            left: `${rect.left}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
            zIndex: "40",
            display: "block"
        });
    };

    togglePreviewBtn.onclick = () => {
        isPreviewPaused = !isPreviewPaused;
        renderStreams();
    };

    resumePreviewBtn.onclick = e => {
        e.stopPropagation();
        isPreviewPaused = false;
        renderStreams();
    };

    screenVideo.onclick = () => {
        if (!camVideo.srcObject) return;
        focusedTile = focusedTile === "screen" ? "none" : "screen";
        applyLayout();
    };

    camVideo.onclick = () => {
        if (!screenVideo.srcObject) return;
        focusedTile = focusedTile === "cam" ? "none" : "cam";
        applyLayout();
    };

    fitBtn.onclick = () => {
        isCoverMode = !isCoverMode;
        fitBtn.style.background = isCoverMode ? "#5865f2" : "rgba(255,255,255,0.16)";
        applyLayout();
    };

    theaterBtn.onclick = () => {
        isTheaterMode = !isTheaterMode;
        theaterBtn.style.background = isTheaterMode ? "#5865f2" : "rgba(255,255,255,0.16)";
        position();
    };

    container.onmouseenter = () => { videoControls.style.opacity = "1"; };
    container.onmouseleave = () => { videoControls.style.opacity = "0"; };
    container.ondblclick = () => theaterBtn.click();

    container.onclick = e => {
        if ((e.target as HTMLElement).closest(".p2p-video-controls") || (e.target as HTMLElement).closest(".p2p-resume-preview-btn")) return;

        container.style.pointerEvents = "none";
        const underEl = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
        container.style.pointerEvents = "auto";

        underEl?.click();
        window.setTimeout(() => position(), 100);
    };

    muteBtn.onclick = () => {
        screenVideo.muted = !screenVideo.muted;
        if (!screenVideo.muted && screenVideo.volume === 0) {
            screenVideo.volume = 1;
            volSlider.value = "1";
        }
        syncMuteUI();
    };

    volSlider.oninput = () => {
        const vol = Number(volSlider.value);
        screenVideo.volume = vol;
        screenVideo.muted = vol === 0;
        syncMuteUI();
    };

    pipBtn.onclick = async () => {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
            } else if (screenVideo.srcObject) {
                await screenVideo.requestPictureInPicture();
            } else if (camVideo.srcObject) {
                await camVideo.requestPictureInPicture();
            }
        } catch (err) {
            console.error("[P2PScreenShare] Erro no Pop-out:", err);
        }
    };

    fsBtn.onclick = () => {
        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            container.requestFullscreen().catch(() => { });
        }
    };

    refreshBtn.onclick = () => callbacks?.onRefresh?.();
    closeBtn.onclick = () => callbacks?.onClose?.();

    syncMuteUI();

    return {
        container,
        screenVideo,
        camVideo,
        volSlider,
        setScreenStream(stream) {
            currentScreenStream = stream;
            renderStreams();
        },
        setCamStream(stream) {
            currentCamStream = stream;
            renderStreams();
        },
        position,
        destroy() {
            if (document.pictureInPictureElement === screenVideo || document.pictureInPictureElement === camVideo) {
                document.exitPictureInPicture().catch(() => { });
            }
            if (document.fullscreenElement === container) {
                document.exitFullscreen().catch(() => { });
            }
            currentScreenStream = null;
            currentCamStream = null;
            screenVideo.srcObject = null;
            camVideo.srcObject = null;
            container.remove();
        }
    };
}

function initP2PStream() {
    const dismissedTargets = new Set<string>();
    const detectedLiveUsers = new Map<string, string>();

    const updateSidebarBadges = () => {
        const activeLive = new Map<string, string>(detectedLiveUsers);
        const me = UserStore.getCurrentUser();
        if (me && (localScreenStream || localCamStream)) {
            activeLive.set(me.id, me.globalName || me.username || "Você");
        }
        watchSessions.forEach(session => {
            if (session.hasScreen || session.hasCam) {
                activeLive.set(session.target.id, session.target.name);
            }
        });
        syncSidebarLiveBadges(activeLive);
    };

    const positionAllOverlays = () => {
        localOverlay?.position();
        watchSessions.forEach(session => session.overlay.position());
    };

    const updateVoiceButtonStyles = () => {
        const camBtn = document.querySelector<HTMLButtonElement>('[data-p2p-injected="cam"]');
        const screenBtn = document.querySelector<HTMLButtonElement>('[data-p2p-injected="screen"]');
        const watchBtn = document.querySelector<HTMLButtonElement>('[data-p2p-injected="watch"]');

        if (camBtn) {
            camBtn.style.backgroundColor = localCamStream ? "#23a559" : "";
            camBtn.style.color = localCamStream ? "#ffffff" : "";
            camBtn.title = localCamStream ? "Desligar Câmera (P2P)" : "Ligar Câmera (P2P)";
        }
        if (screenBtn) {
            screenBtn.style.backgroundColor = localScreenStream ? "#23a559" : "";
            screenBtn.style.color = localScreenStream ? "#ffffff" : "";
            screenBtn.title = localScreenStream ? "Opções da transmissão (P2P)" : "Compartilhar Tela (P2P)";
        }
        if (watchBtn) {
            const count = watchSessions.size;
            watchBtn.style.backgroundColor = count > 0 ? "#5865f2" : "";
            watchBtn.style.color = count > 0 ? "#ffffff" : "";
            watchBtn.title = count > 0 ? `Assistindo ${count} transmissão(ões) (P2P)` : "Escolher quem assistir (P2P)";
        }
    };

    const switchScreenSource = async () => {
        if (!localScreenStream) return;
        try {
            const sources = await Native.getDesktopSources();
            const selection = await openScreenPicker(sources, "Trocar Tela (Ao Vivo)");
            if (!selection) return;

            const newStream = await captureScreen(selection);
            const newVideoTrack = newStream.getVideoTracks()[0] || null;
            const newAudioTrack = newStream.getAudioTracks()[0] || null;

            activeViewerCalls.forEach(entry => {
                if (entry.kind !== "screen") return;
                const pc = entry.call.peerConnection;
                if (!pc) return;
                pc.getSenders().forEach(sender => {
                    if (sender.track?.kind === "video" && newVideoTrack) {
                        sender.replaceTrack(newVideoTrack).catch(() => { });
                    } else if (sender.track?.kind === "audio") {
                        sender.replaceTrack(newAudioTrack).catch(() => { });
                    }
                });
                applyMaintainFramerate(entry.call);
            });

            const oldStream = localScreenStream;
            localScreenStream = newStream;
            if (newVideoTrack) {
                newVideoTrack.onended = () => stopScreenHost();
            }

            oldStream.getTracks().forEach(t => {
                t.onended = null;
                t.stop();
            });

            syncLocalOverlay();
        } catch (err) {
            console.error("[P2PScreenShare] Erro ao trocar tela:", err);
        }
    };

    const syncLocalOverlay = () => {
        const me = UserStore.getCurrentUser();
        if (!me) return;

        if (!localScreenStream && !localCamStream) {
            localOverlay?.destroy();
            localOverlay = null;
            updateSidebarBadges();
            return;
        }

        if (!localOverlay) {
            const myName = me.globalName || me.username || "Você";
            localOverlay = createTileOverlay(me.id, myName, true);
        }

        localOverlay.setScreenStream(localScreenStream);
        localOverlay.setCamStream(localCamStream);
        updateSidebarBadges();
    };

    const stopScreenHost = () => {
        document.getElementById("p2p-stream-action-menu")?.remove();
        localScreenStream?.getTracks().forEach(t => t.stop());
        localScreenStream = null;
        activeViewerCalls.forEach(entry => {
            if (entry.kind === "screen") {
                try { entry.call.close(); } catch { }
                activeViewerCalls.delete(entry);
            }
        });
        hostScreenPeer?.destroy();
        hostScreenPeer = null;
        syncLocalOverlay();
        updateVoiceButtonStyles();
    };

    const stopCamHost = () => {
        localCamStream?.getTracks().forEach(t => t.stop());
        localCamStream = null;
        activeViewerCalls.forEach(entry => {
            if (entry.kind === "cam") {
                try { entry.call.close(); } catch { }
                activeViewerCalls.delete(entry);
            }
        });
        hostCamPeer?.destroy();
        hostCamPeer = null;
        syncLocalOverlay();
        updateVoiceButtonStyles();
    };

    const stopWatchingUser = (targetId: string, userDismissed = false) => {
        if (userDismissed) {
            dismissedTargets.add(targetId);
        }
        const session = watchSessions.get(targetId);
        if (!session) return;

        if (session.reconnectTimer) {
            clearInterval(session.reconnectTimer);
        }
        session.screenPeer?.destroy();
        session.camPeer?.destroy();
        session.overlay.destroy();
        watchSessions.delete(targetId);
        updateVoiceButtonStyles();
        updateSidebarBadges();
    };

    const stopAllWatching = () => {
        Array.from(watchSessions.keys()).forEach(id => stopWatchingUser(id, false));
    };

    const toggleScreenShare = async () => {
        if (localScreenStream) {
            const existingMenu = document.getElementById("p2p-stream-action-menu");
            if (existingMenu) {
                existingMenu.remove();
                return;
            }
            const screenBtn = document.querySelector<HTMLElement>('[data-p2p-injected="screen"]');
            if (screenBtn) {
                openStreamActionMenu(screenBtn, () => switchScreenSource(), () => stopScreenHost());
            } else {
                stopScreenHost();
            }
            return;
        }
        try {
            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) return;

            const sources = await Native.getDesktopSources();
            const selection = await openScreenPicker(sources);
            if (!selection) return;

            localScreenStream = await captureScreen(selection);
            hostScreenPeer = new Peer(`${SCREEN_PREFIX}${currentUser.id}`, { config: ICE_CONFIG });

            hostScreenPeer.on("open", () => {
                syncLocalOverlay();
                updateVoiceButtonStyles();
            });

            hostScreenPeer.on("connection", conn => {
                if (!isUserInSameVoiceChannel(conn.metadata?.userId, conn.metadata?.channelId)) {
                    try { conn.close(); } catch { }
                }
            });

            hostScreenPeer.on("call", (call: MediaConnection) => {
                const { userId, channelId } = call.metadata || {};
                if (!isUserInSameVoiceChannel(userId, channelId)) {
                    console.warn("[P2PScreenShare] Acesso negado (fora da call):", userId);
                    try { call.close(); } catch { }
                    return;
                }
                const entry: ViewerCallEntry = { userId, kind: "screen", call };
                activeViewerCalls.add(entry);
                call.on("close", () => activeViewerCalls.delete(entry));
                call.answer(localScreenStream!);
                applyMaintainFramerate(call);
            });

            hostScreenPeer.on("error", err => {
                console.error("[P2PScreenShare] Screen Host Error:", err);
                stopScreenHost();
            });

            localScreenStream.getVideoTracks()[0].onended = () => stopScreenHost();
        } catch (err) {
            console.error("[P2PScreenShare]", err);
            stopScreenHost();
        }
    };

    const toggleCameraShare = async () => {
        if (localCamStream) {
            stopCamHost();
            return;
        }
        try {
            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) return;

            const selection = await openCameraPicker();
            if (!selection) return;

            localCamStream = await navigator.mediaDevices.getUserMedia({
                video: {
                    deviceId: { exact: selection.cameraId },
                    width: { ideal: selection.width },
                    height: { ideal: selection.height },
                    frameRate: { ideal: selection.fps }
                },
                audio: false
            });

            hostCamPeer = new Peer(`${CAM_PREFIX}${currentUser.id}`, { config: ICE_CONFIG });

            hostCamPeer.on("open", () => {
                syncLocalOverlay();
                updateVoiceButtonStyles();
            });

            hostCamPeer.on("connection", conn => {
                if (!isUserInSameVoiceChannel(conn.metadata?.userId, conn.metadata?.channelId)) {
                    try { conn.close(); } catch { }
                }
            });

            hostCamPeer.on("call", (call: MediaConnection) => {
                const { userId, channelId } = call.metadata || {};
                if (!isUserInSameVoiceChannel(userId, channelId)) {
                    console.warn("[P2PScreenShare] Acesso negado (fora da call):", userId);
                    try { call.close(); } catch { }
                    return;
                }
                const entry: ViewerCallEntry = { userId, kind: "cam", call };
                activeViewerCalls.add(entry);
                call.on("close", () => activeViewerCalls.delete(entry));
                call.answer(localCamStream!);
                applyMaintainFramerate(call);
            });

            hostCamPeer.on("error", err => {
                console.error("[P2PScreenShare] Cam Host Error:", err);
                stopCamHost();
            });

            localCamStream.getVideoTracks()[0].onended = () => stopCamHost();
        } catch (err) {
            console.error("[P2PScreenShare]", err);
            stopCamHost();
        }
    };

    const connectToTarget = (target: { id: string; name: string; }) => {
        if (watchSessions.has(target.id)) {
            stopWatchingUser(target.id, false);
        }

        dismissedTargets.delete(target.id);

        const overlay = createTileOverlay(target.id, target.name, false, {
            onRefresh: () => connectToTarget(target),
            onClose: () => stopWatchingUser(target.id, true)
        });

        const session: WatchSession = {
            target,
            overlay,
            screenPeer: null,
            camPeer: null,
            hasScreen: false,
            hasCam: false,
            tryingScreen: false,
            tryingCam: false,
            reconnectTimer: null
        };

        watchSessions.set(target.id, session);
        updateVoiceButtonStyles();

        let initialAttempts = 0;

        const checkInitialFail = () => {
            initialAttempts++;
            if (initialAttempts >= 2 && !session.hasScreen && !session.hasCam) {
                stopWatchingUser(target.id, false);
            }
        };

        const tryConnectScreen = () => {
            if (session.hasScreen || session.tryingScreen || !watchSessions.has(target.id)) return;
            session.tryingScreen = true;

            session.screenPeer?.destroy();
            session.screenPeer = new Peer({ config: ICE_CONFIG });

            session.screenPeer.on("open", () => {
                const call = session.screenPeer!.call(`${SCREEN_PREFIX}${target.id}`, createDummyStream(), {
                    metadata: getAuthMetadata()
                });

                call.on("stream", remoteStream => {
                    session.hasScreen = true;
                    session.tryingScreen = false;
                    session.overlay.setScreenStream(remoteStream);
                    updateSidebarBadges();
                });

                call.on("close", () => {
                    session.hasScreen = false;
                    session.tryingScreen = false;
                    session.overlay.setScreenStream(null);
                    if (!session.hasCam) stopWatchingUser(target.id, false);
                });

                call.on("error", () => {
                    session.tryingScreen = false;
                });
            });

            session.screenPeer.on("error", () => {
                session.tryingScreen = false;
                checkInitialFail();
            });
        };

        const tryConnectCam = () => {
            if (session.hasCam || session.tryingCam || !watchSessions.has(target.id)) return;
            session.tryingCam = true;

            session.camPeer?.destroy();
            session.camPeer = new Peer({ config: ICE_CONFIG });

            session.camPeer.on("open", () => {
                const call = session.camPeer!.call(`${CAM_PREFIX}${target.id}`, createDummyStream(), {
                    metadata: getAuthMetadata()
                });

                call.on("stream", remoteStream => {
                    session.hasCam = true;
                    session.tryingCam = false;
                    session.overlay.setCamStream(remoteStream);
                    updateSidebarBadges();
                });

                call.on("close", () => {
                    session.hasCam = false;
                    session.tryingCam = false;
                    session.overlay.setCamStream(null);
                    if (!session.hasScreen) stopWatchingUser(target.id, false);
                });

                call.on("error", () => {
                    session.tryingCam = false;
                });
            });

            session.camPeer.on("error", () => {
                session.tryingCam = false;
                checkInitialFail();
            });
        };

        tryConnectScreen();
        tryConnectCam();

        session.reconnectTimer = window.setInterval(() => {
            if (!watchSessions.has(target.id)) return;
            if (!session.hasScreen) tryConnectScreen();
            if (!session.hasCam) tryConnectCam();
        }, 3000);
    };

    const openWatchFlow = async () => {
        const members = getCurrentCallMembers();
        const target = await openWatchPicker(members);
        if (!target) return;
        connectToTarget(target);
    };

    const injectIntoVoicePanel = () => {
        const inCall = Boolean(SelectedChannelStore.getVoiceChannelId());
        if (!inCall) {
            dismissedTargets.clear();
            detectedLiveUsers.clear();
            removeSidebarLiveBadges();
            if (localScreenStream) stopScreenHost();
            if (localCamStream) stopCamHost();
            if (watchSessions.size > 0) stopAllWatching();
            positionAllOverlays();
            return;
        }

        positionAllOverlays();
        updateSidebarBadges();
        pruneUnauthorizedViewers();

        const actionBar = document.querySelector<HTMLDivElement>('div[class*="actionButtons_"]');
        if (!actionBar || actionBar.querySelector('[data-p2p-injected="cam"]')) return;

        const buttons = Array.from(actionBar.querySelectorAll<HTMLButtonElement>("button:not([data-p2p-injected])"));
        if (buttons.length < 2) return;

        const origCamBtn = buttons.find(b => /câmera|camera|vídeo|video/i.test(b.getAttribute("aria-label") || "")) || buttons[0];
        const origScreenBtn = buttons.find(b => /tela|screen|transmitir|stream/i.test(b.getAttribute("aria-label") || "")) || buttons[1];

        if (!origCamBtn || !origScreenBtn || origCamBtn === origScreenBtn) return;

        const makeCloneButton = (origBtn: HTMLButtonElement, type: "cam" | "screen" | "watch", onClick: () => void, customSvg?: string) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = origBtn.className;
            btn.setAttribute("data-p2p-injected", type);
            btn.onclick = e => {
                e.preventDefault();
                e.stopPropagation();
                onClick();
            };

            if (customSvg) {
                btn.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;">${customSvg}</div>`;
            } else {
                const svg = origBtn.querySelector("svg");
                if (svg) btn.appendChild(svg.cloneNode(true));
            }
            return btn;
        };

        const p2pCamBtn = makeCloneButton(origCamBtn, "cam", toggleCameraShare, ICON_CAM);
        const p2pScreenBtn = makeCloneButton(origScreenBtn, "screen", toggleScreenShare, ICON_SCREEN);
        const p2pWatchBtn = makeCloneButton(origScreenBtn, "watch", openWatchFlow, ICON_EYE);

        origCamBtn.style.display = "none";
        origCamBtn.setAttribute("data-p2p-hidden", "true");
        origScreenBtn.style.display = "none";
        origScreenBtn.setAttribute("data-p2p-hidden", "true");

        origCamBtn.parentElement?.insertBefore(p2pCamBtn, origCamBtn);
        origScreenBtn.parentElement?.insertBefore(p2pScreenBtn, origScreenBtn);
        origScreenBtn.parentElement?.insertBefore(p2pWatchBtn, origScreenBtn);

        updateVoiceButtonStyles();
    };

    uiSyncInterval = window.setInterval(() => injectIntoVoicePanel(), 350);
    injectIntoVoicePanel();

    const ensureScannerPeer = () => {
        if (scannerPeer && !scannerPeer.destroyed) {
            if (scannerPeer.disconnected) {
                try { scannerPeer.reconnect(); } catch { }
            }
            return;
        }
        scannerPeer = new Peer({ config: ICE_CONFIG });
        scannerPeer.on("error", () => { });
        scannerPeer.on("disconnected", () => {
            window.setTimeout(() => {
                if (scannerPeer && !scannerPeer.destroyed && scannerPeer.disconnected) {
                    try { scannerPeer.reconnect(); } catch { }
                }
            }, 2000);
        });
    };

    ensureScannerPeer();

    let isScanning = false;
    const scanCallMembers = async () => {
        ensureScannerPeer();
        if (isScanning || !scannerPeer || !scannerPeer.open) return;

        const members = getCurrentCallMembers();
        if (members.length === 0) return;

        isScanning = true;
        try {
            const results = await Promise.all(
                members.map(async (m): Promise<LiveMemberInfo> => {
                    const [screen, cam] = await Promise.all([
                        probePeer(`${SCREEN_PREFIX}${m.id}`),
                        probePeer(`${CAM_PREFIX}${m.id}`)
                    ]);
                    return { id: m.id, name: m.name, screen, cam };
                })
            );

            results.forEach(r => {
                if (!r.screen && !r.cam) {
                    dismissedTargets.delete(r.id);
                    detectedLiveUsers.delete(r.id);
                } else {
                    detectedLiveUsers.set(r.id, r.name);
                    if (!watchSessions.has(r.id) && !dismissedTargets.has(r.id)) {
                        connectToTarget({ id: r.id, name: r.name });
                    }
                }
            });
            updateSidebarBadges();
        } finally {
            isScanning = false;
        }
    };

    scanInterval = window.setInterval(scanCallMembers, 4000);
}

export default definePlugin({
    name: "P2PScreenShare",
    description: "Transmissão de tela e câmera P2P via WebRTC independente dos servidores do Discord.",
    authors: [
        {
            name: "Levvy",
            id: 925351019460849695n
        }
    ],

    settingsAboutComponent: () => (
        <div style={{ marginTop: "8px", fontSize: "14px" }}>
            <a
                href="https://github.com/samuellfz/vencord-p2p-screenshare"
                target="_blank"
                rel="noreferrer"
                style={{ color: "var(--text-link)", textDecoration: "underline", fontWeight: 600 }}
            >
                Ver projeto no GitHub
            </a>
        </div>
    ),

    start() {
        initP2PStream();
    },

    stop() {
        if (uiSyncInterval) {
            clearInterval(uiSyncInterval);
            uiSyncInterval = null;
        }
        document.getElementById("p2p-stream-action-menu")?.remove();
        restoreDiscordVoiceButtons();
        removeSidebarLiveBadges();
        if (scanInterval) {
            clearInterval(scanInterval);
            scanInterval = null;
        }
        activeViewerCalls.forEach(entry => {
            try { entry.call.close(); } catch { }
        });
        activeViewerCalls.clear();
        localScreenStream?.getTracks().forEach(t => t.stop());
        localCamStream?.getTracks().forEach(t => t.stop());
        localScreenStream = null;
        localCamStream = null;
        hostScreenPeer?.destroy();
        hostCamPeer?.destroy();
        scannerPeer?.destroy();
        localOverlay?.destroy();
        localOverlay = null;
        watchSessions.forEach(session => {
            if (session.reconnectTimer) clearInterval(session.reconnectTimer);
            session.screenPeer?.destroy();
            session.camPeer?.destroy();
            session.overlay.destroy();
        });
        watchSessions.clear();
    }
});
