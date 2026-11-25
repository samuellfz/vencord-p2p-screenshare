import definePlugin, { PluginNative } from "@utils/types";
import { SelectedChannelStore, UserStore, VoiceStateStore } from "@webpack/common";
import Peer, { MediaConnection } from "peerjs";

const Native = VencordNative.pluginHelpers.P2PScreenShare as PluginNative<typeof import("./native")>;

let hostScreenPeer: Peer | null = null;
let hostCamPeer: Peer | null = null;
let watchScreenPeer: Peer | null = null;
let watchCamPeer: Peer | null = null;
let scannerPeer: Peer | null = null;
let scanInterval: number | null = null;
let reconnectInterval: number | null = null;

let localScreenStream: MediaStream | null = null;
let localCamStream: MediaStream | null = null;

let uiContainer: HTMLDivElement | null = null;
let cleanupDrag: (() => void) | null = null;

const SCREEN_PREFIX = "vencord-p2p-screen-";
const CAM_PREFIX = "vencord-p2p-cam-";
const ICE_CONFIG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

const ICON_VOL_ON = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`;
const ICON_VOL_OFF = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;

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

function probePeer(peerId: string): Promise<boolean> {
    return new Promise(resolve => {
        if (!scannerPeer || !scannerPeer.open || scannerPeer.destroyed) {
            return resolve(false);
        }

        let settled = false;
        const finish = (result: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };

        const timer = window.setTimeout(() => {
            try { conn.close(); } catch { }
            finish(false);
        }, 2500);

        const conn = scannerPeer.connect(peerId, { reliable: false });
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

async function openScreenPicker(sources: DesktopSource[]): Promise<ScreenPickerResult | null> {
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
        header.innerHTML = `<strong style="font-size:16px;">Compartilhar Tela</strong>`;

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

function makeDraggable(container: HTMLElement, handle: HTMLElement) {
    let isDragging = false;
    let offsetX = 0;
    let offsetY = 0;

    const onMouseDown = (e: MouseEvent) => {
        if ((e.target as HTMLElement).tagName === "BUTTON") return;
        isDragging = true;
        const rect = container.getBoundingClientRect();
        container.style.right = "auto";
        container.style.left = `${rect.left}px`;
        container.style.top = `${rect.top}px`;
        offsetX = e.clientX - rect.left;
        offsetY = e.clientY - rect.top;
        handle.style.cursor = "grabbing";
        e.preventDefault();
    };

    const onMouseMove = (e: MouseEvent) => {
        if (!isDragging) return;
        const maxX = window.innerWidth - container.offsetWidth;
        const maxY = window.innerHeight - container.offsetHeight;
        container.style.left = `${Math.max(0, Math.min(e.clientX - offsetX, maxX))}px`;
        container.style.top = `${Math.max(0, Math.min(e.clientY - offsetY, maxY))}px`;
    };

    const onMouseUp = () => {
        if (!isDragging) return;
        isDragging = false;
        handle.style.cursor = "grab";
    };

    handle.addEventListener("mousedown", onMouseDown);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);

    return () => {
        handle.removeEventListener("mousedown", onMouseDown);
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
    };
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

function createOverlayUI() {
    uiContainer = document.createElement("div");
    uiContainer.id = "vencord-p2p-overlay";
    Object.assign(uiContainer.style, {
        position: "fixed",
        top: "12px",
        right: "12px",
        zIndex: "99999",
        backgroundColor: "#1e1f22",
        color: "#dbdee1",
        borderRadius: "10px",
        boxShadow: "0 8px 28px rgba(0,0,0,0.65)",
        display: "flex",
        flexDirection: "column",
        fontFamily: "sans-serif",
        fontSize: "13px",
        border: "1px solid #313338",
        userSelect: "none",
        overflow: "hidden"
    });

    uiContainer.innerHTML = `
        <div id="p2p-drag-handle" style="display:flex; justify-content:space-between; align-items:center; gap:12px; padding:7px 12px; background:#2b2d31; cursor:grab; border-bottom:1px solid #313338;">
            <div style="display:flex; align-items:center; gap:8px;">
                <span style="font-size:12px; font-weight:600; color:#dbdee1; letter-spacing:0.3px;">⋮⋮ P2P Stream</span>
                <span id="p2p-header-badge" style="display:none; background:#da373c; color:white; font-size:10px; font-weight:700; padding:1px 6px; border-radius:10px;"></span>
            </div>
            <button id="p2p-min-btn" title="Minimizar/Expandir" style="background:transparent; color:#b5bac1; border:none; cursor:pointer; font-size:14px; line-height:1; padding:0 4px;">—</button>
        </div>

        <div id="p2p-body" style="padding:10px; display:flex; flex-direction:column; gap:8px;">
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                <button id="p2p-screen-btn" style="background:#5865f2; color:white; border:none; padding:6px 12px; border-radius:5px; cursor:pointer; font-weight:500;">Tela</button>
                <button id="p2p-stop-screen-btn" style="background:#da373c; color:white; border:none; padding:6px 12px; border-radius:5px; cursor:pointer; font-weight:500; display:none;">Parar Tela</button>

                <button id="p2p-cam-btn" style="background:#5865f2; color:white; border:none; padding:6px 12px; border-radius:5px; cursor:pointer; font-weight:500;">Câmera</button>
                <button id="p2p-stop-cam-btn" style="background:#da373c; color:white; border:none; padding:6px 12px; border-radius:5px; cursor:pointer; font-weight:500; display:none;">Parar Cam</button>

                <button id="p2p-watch-btn" style="background:#23a559; color:white; border:none; padding:6px 12px; border-radius:5px; cursor:pointer; font-weight:500;">Assistir</button>
                <button id="p2p-stop-watch-btn" style="background:#da373c; color:white; border:none; padding:6px 12px; border-radius:5px; cursor:pointer; font-weight:500; display:none;">Fechar Player</button>
            </div>

            <div id="p2p-live-bar" style="display:none; flex-direction:column; gap:5px; background:#2b2d31; padding:7px 9px; border-radius:6px; border:1px solid #3f4147;">
                <span style="font-size:10px; font-weight:700; color:#f23f43; text-transform:uppercase; letter-spacing:0.4px;">● Ao vivo na sua call</span>
                <div id="p2p-live-list" style="display:flex; flex-wrap:wrap; gap:6px;"></div>
            </div>

            <div style="display:flex; flex-direction:column; gap:2px; font-size:11px; color:#949ba4; user-select:text;">
                <div id="p2p-host-status">Pronto</div>
                <div id="p2p-watch-status" style="display:none;"></div>
            </div>

            <div id="p2p-preview-section" style="display:none; flex-direction:column; gap:5px; background:#111214; padding:6px; border-radius:6px; border:1px solid #313338;">
                <div style="display:flex; justify-content:space-between; align-items:center; padding:0 2px;">
                    <span style="font-size:11px; color:#b5bac1; font-weight:600;">Sua Prévia</span>
                    <button id="p2p-toggle-preview-btn" style="background:transparent; color:#949ba4; border:none; font-size:11px; cursor:pointer; padding:0;">Ocultar</button>
                </div>
                <div id="p2p-preview-videos" style="display:flex; gap:6px; align-items:center;">
                    <video id="p2p-local-screen-preview" autoplay playsinline muted style="display:none; width:210px; aspect-ratio:16/9; object-fit:cover; background:#000; border-radius:4px;"></video>
                    <video id="p2p-local-cam-preview" autoplay playsinline muted style="display:none; width:120px; aspect-ratio:16/9; object-fit:cover; background:#000; border-radius:4px;"></video>
                </div>
            </div>

            <div id="p2p-stage" style="display:none; position:relative; resize:both; overflow:hidden; width:720px; height:405px; min-width:340px; min-height:200px; max-width:94vw; max-height:85vh; background:#0b0c0e; border-radius:8px; border:1px solid #3f4147;">
                <div id="p2p-tiles" style="position:relative; width:100%; height:100%; display:flex; align-items:center; justify-content:center; gap:6px; padding:6px; box-sizing:border-box;">
                    <video id="p2p-screen-video" autoplay playsinline title="Clique para focar • Duplo clique para tela cheia" style="display:none; flex:2; min-width:0; height:100%; object-fit:contain; background:#000; border-radius:6px; cursor:pointer; transition:all 0.2s ease;"></video>
                    <video id="p2p-cam-video" autoplay playsinline title="Clique para focar • Duplo clique para tela cheia" style="display:none; flex:1; min-width:0; height:100%; object-fit:contain; background:#000; border-radius:6px; cursor:pointer; transition:all 0.2s ease;"></video>
                </div>

                <div id="p2p-video-controls" style="position:absolute; left:0; right:0; bottom:0; padding:26px 12px 10px 12px; background:linear-gradient(transparent, rgba(0,0,0,0.9)); display:flex; align-items:center; justify-content:space-between; gap:10px; opacity:0; transition:opacity 0.2s ease; z-index:10;">
                    <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                        <span style="background:#da373c; color:white; font-size:10px; font-weight:700; padding:2px 6px; border-radius:4px; letter-spacing:0.5px; flex-shrink:0;">● AO VIVO</span>
                        <span id="p2p-streamer-name" style="color:white; font-size:12px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"></span>
                    </div>

                    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                        <button id="p2p-refresh-btn" title="Atualizar" style="background:rgba(255,255,255,0.14); color:white; border:none; border-radius:4px; padding:4px 8px; cursor:pointer; font-size:13px; line-height:1;">↻</button>
                        <button id="p2p-mute-btn" title="Mutar/Desmutar" style="background:rgba(255,255,255,0.14); color:white; border:none; border-radius:4px; padding:5px 7px; cursor:pointer; display:flex; align-items:center; justify-content:center;">${ICON_VOL_ON}</button>
                        <input id="p2p-vol-slider" type="range" min="0" max="1" step="0.05" value="1" style="width:65px; accent-color:#5865f2; cursor:pointer;" />
                        <button id="p2p-fit-btn" title="Ajustar / Preencher" style="background:rgba(255,255,255,0.14); color:white; border:none; border-radius:4px; padding:4px 8px; cursor:pointer; font-size:12px;">⊞</button>
                        <button id="p2p-theater-btn" title="Modo Teatro" style="background:rgba(255,255,255,0.14); color:white; border:none; border-radius:4px; padding:4px 8px; cursor:pointer; font-size:12px;">⤢</button>
                        <button id="p2p-pip-btn" title="Pop-out" style="background:rgba(255,255,255,0.14); color:white; border:none; border-radius:4px; padding:4px 8px; cursor:pointer; font-size:12px;">⧉ Pop-out</button>
                        <button id="p2p-fs-btn" title="Tela Cheia" style="background:rgba(255,255,255,0.14); color:white; border:none; border-radius:4px; padding:4px 8px; cursor:pointer; font-size:12px;">⛶</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    document.body.appendChild(uiContainer);

    const dragHandle = uiContainer.querySelector("#p2p-drag-handle") as HTMLDivElement;
    const headerBadge = uiContainer.querySelector("#p2p-header-badge") as HTMLSpanElement;
    const minBtn = uiContainer.querySelector("#p2p-min-btn") as HTMLButtonElement;
    const bodyEl = uiContainer.querySelector("#p2p-body") as HTMLDivElement;

    const screenBtn = uiContainer.querySelector("#p2p-screen-btn") as HTMLButtonElement;
    const stopScreenBtn = uiContainer.querySelector("#p2p-stop-screen-btn") as HTMLButtonElement;
    const camBtn = uiContainer.querySelector("#p2p-cam-btn") as HTMLButtonElement;
    const stopCamBtn = uiContainer.querySelector("#p2p-stop-cam-btn") as HTMLButtonElement;
    const watchBtn = uiContainer.querySelector("#p2p-watch-btn") as HTMLButtonElement;
    const stopWatchBtn = uiContainer.querySelector("#p2p-stop-watch-btn") as HTMLButtonElement;

    const liveBar = uiContainer.querySelector("#p2p-live-bar") as HTMLDivElement;
    const liveList = uiContainer.querySelector("#p2p-live-list") as HTMLDivElement;

    const hostStatusEl = uiContainer.querySelector("#p2p-host-status") as HTMLDivElement;
    const watchStatusEl = uiContainer.querySelector("#p2p-watch-status") as HTMLDivElement;

    const previewSection = uiContainer.querySelector("#p2p-preview-section") as HTMLDivElement;
    const togglePreviewBtn = uiContainer.querySelector("#p2p-toggle-preview-btn") as HTMLButtonElement;
    const previewVideos = uiContainer.querySelector("#p2p-preview-videos") as HTMLDivElement;
    const localScreenPreview = uiContainer.querySelector("#p2p-local-screen-preview") as HTMLVideoElement;
    const localCamPreview = uiContainer.querySelector("#p2p-local-cam-preview") as HTMLVideoElement;

    const stageEl = uiContainer.querySelector("#p2p-stage") as HTMLDivElement;
    const screenVideoEl = uiContainer.querySelector("#p2p-screen-video") as HTMLVideoElement;
    const camVideoEl = uiContainer.querySelector("#p2p-cam-video") as HTMLVideoElement;
    const videoControls = uiContainer.querySelector("#p2p-video-controls") as HTMLDivElement;
    const streamerNameEl = uiContainer.querySelector("#p2p-streamer-name") as HTMLSpanElement;
    const refreshBtn = uiContainer.querySelector("#p2p-refresh-btn") as HTMLButtonElement;
    const muteBtn = uiContainer.querySelector("#p2p-mute-btn") as HTMLButtonElement;
    const volSlider = uiContainer.querySelector("#p2p-vol-slider") as HTMLInputElement;
    const fitBtn = uiContainer.querySelector("#p2p-fit-btn") as HTMLButtonElement;
    const theaterBtn = uiContainer.querySelector("#p2p-theater-btn") as HTMLButtonElement;
    const pipBtn = uiContainer.querySelector("#p2p-pip-btn") as HTMLButtonElement;
    const fsBtn = uiContainer.querySelector("#p2p-fs-btn") as HTMLButtonElement;

    cleanupDrag = makeDraggable(uiContainer, dragHandle);

    let currentTarget: { id: string; name: string; } | null = null;
    let screenLiveText = "";
    let camLiveText = "";
    let isPreviewHidden = false;
    let focusedTile: "none" | "screen" | "cam" = "none";
    let isCoverMode = false;
    let isTheaterMode = false;
    let savedNormalRect: { left: string; top: string; right: string; width: string; height: string; } | null = null;

    const applyStageLayout = () => {
        const hasScreen = Boolean(screenVideoEl.srcObject);
        const hasCam = Boolean(camVideoEl.srcObject);

        const fit = isCoverMode ? "cover" : "contain";
        screenVideoEl.style.objectFit = fit;
        camVideoEl.style.objectFit = fit;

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
                right: "14px",
                bottom: "52px",
                width: "26%",
                height: "auto",
                flex: "none",
                zIndex: "5",
                border: "2px solid rgba(255,255,255,0.25)",
                boxShadow: "0 4px 16px rgba(0,0,0,0.7)"
            });
        };

        if (hasScreen && hasCam) {
            if (focusedTile === "screen") {
                resetTile(screenVideoEl, "1");
                setAsPip(camVideoEl);
            } else if (focusedTile === "cam") {
                resetTile(camVideoEl, "1");
                setAsPip(screenVideoEl);
            } else {
                resetTile(screenVideoEl, "2");
                resetTile(camVideoEl, "1");
            }
        } else {
            focusedTile = "none";
            if (hasScreen) resetTile(screenVideoEl, "1");
            if (hasCam) resetTile(camVideoEl, "1");
        }
    };

    screenVideoEl.onclick = () => {
        if (!camVideoEl.srcObject) return;
        focusedTile = focusedTile === "screen" ? "none" : "screen";
        applyStageLayout();
    };

    camVideoEl.onclick = () => {
        if (!screenVideoEl.srcObject) return;
        focusedTile = focusedTile === "cam" ? "none" : "cam";
        applyStageLayout();
    };

    fitBtn.onclick = () => {
        isCoverMode = !isCoverMode;
        fitBtn.style.background = isCoverMode ? "#5865f2" : "rgba(255,255,255,0.14)";
        applyStageLayout();
    };

    theaterBtn.onclick = () => {
        if (!uiContainer) return;
        isTheaterMode = !isTheaterMode;

        if (isTheaterMode) {
            savedNormalRect = {
                left: uiContainer.style.left,
                top: uiContainer.style.top,
                right: uiContainer.style.right,
                width: stageEl.style.width,
                height: stageEl.style.height
            };
            Object.assign(uiContainer.style, { left: "3vw", top: "3vh", right: "auto" });
            Object.assign(stageEl.style, { width: "92vw", height: "78vh" });
            theaterBtn.style.background = "#5865f2";
        } else {
            if (savedNormalRect) {
                uiContainer.style.left = savedNormalRect.left;
                uiContainer.style.top = savedNormalRect.top;
                uiContainer.style.right = savedNormalRect.right;
                stageEl.style.width = savedNormalRect.width;
                stageEl.style.height = savedNormalRect.height;
            }
            theaterBtn.style.background = "rgba(255,255,255,0.14)";
        }
    };

    const updatePreviewVisibility = () => {
        const hasAny = Boolean(localScreenStream || localCamStream);
        previewSection.style.display = hasAny ? "flex" : "none";
        previewVideos.style.display = isPreviewHidden ? "none" : "flex";
        togglePreviewBtn.textContent = isPreviewHidden ? "Mostrar" : "Ocultar";
    };

    togglePreviewBtn.onclick = () => {
        isPreviewHidden = !isPreviewHidden;
        updatePreviewVisibility();
    };

    const updateHostStatus = () => {
        const parts = [screenLiveText, camLiveText].filter(Boolean);
        hostStatusEl.textContent = parts.length ? `Transmitindo: ${parts.join(" + ")}` : "Pronto";
        updatePreviewVisibility();
    };

    const setWatchStatus = (msg: string) => {
        watchStatusEl.textContent = msg;
        watchStatusEl.style.display = msg ? "block" : "none";
    };

    stageEl.onmouseenter = () => { videoControls.style.opacity = "1"; };
    stageEl.onmouseleave = () => { videoControls.style.opacity = "0"; };

    muteBtn.onclick = () => {
        screenVideoEl.muted = !screenVideoEl.muted;
        muteBtn.innerHTML = screenVideoEl.muted || screenVideoEl.volume === 0 ? ICON_VOL_OFF : ICON_VOL_ON;
    };

    volSlider.oninput = () => {
        const vol = Number(volSlider.value);
        screenVideoEl.volume = vol;
        screenVideoEl.muted = vol === 0;
        muteBtn.innerHTML = vol === 0 ? ICON_VOL_OFF : ICON_VOL_ON;
    };

    stageEl.ondblclick = () => fsBtn.click();

    let isMinimized = false;
    minBtn.onclick = () => {
        isMinimized = !isMinimized;
        bodyEl.style.display = isMinimized ? "none" : "flex";
        minBtn.textContent = isMinimized ? "+" : "—";
    };

    pipBtn.onclick = async () => {
        try {
            if (document.pictureInPictureElement) {
                await document.exitPictureInPicture();
            } else if (screenVideoEl.srcObject) {
                await screenVideoEl.requestPictureInPicture();
            } else if (camVideoEl.srcObject) {
                await camVideoEl.requestPictureInPicture();
            }
        } catch (err) {
            console.error("[P2PScreenShare] Erro no Pop-out:", err);
        }
    };

    fsBtn.onclick = () => {
        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            stageEl.requestFullscreen().catch(() => { });
        }
    };

    const stopScreenHost = () => {
        localScreenStream?.getTracks().forEach(t => t.stop());
        localScreenStream = null;
        localScreenPreview.srcObject = null;
        localScreenPreview.style.display = "none";

        hostScreenPeer?.destroy();
        hostScreenPeer = null;
        screenBtn.style.display = "inline-block";
        stopScreenBtn.style.display = "none";
        screenLiveText = "";
        updateHostStatus();
    };

    const stopCamHost = () => {
        localCamStream?.getTracks().forEach(t => t.stop());
        localCamStream = null;
        localCamPreview.srcObject = null;
        localCamPreview.style.display = "none";

        hostCamPeer?.destroy();
        hostCamPeer = null;
        camBtn.style.display = "inline-block";
        stopCamBtn.style.display = "none";
        camLiveText = "";
        updateHostStatus();
    };

    const stopWatching = (msg = "") => {
        if (reconnectInterval) {
            clearInterval(reconnectInterval);
            reconnectInterval = null;
        }
        if (isTheaterMode) theaterBtn.click();
        if (document.pictureInPictureElement) {
            document.exitPictureInPicture().catch(() => { });
        }
        if (document.fullscreenElement === stageEl) {
            document.exitFullscreen().catch(() => { });
        }
        watchScreenPeer?.destroy();
        watchScreenPeer = null;
        watchCamPeer?.destroy();
        watchCamPeer = null;
        currentTarget = null;
        focusedTile = "none";

        screenVideoEl.srcObject = null;
        screenVideoEl.style.display = "none";
        camVideoEl.srcObject = null;
        camVideoEl.style.display = "none";
        stageEl.style.display = "none";

        watchBtn.style.display = "inline-block";
        stopWatchBtn.style.display = "none";
        setWatchStatus(msg);
    };

    screenBtn.onclick = async () => {
        try {
            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) return;

            hostStatusEl.textContent = "Listando telas...";
            const sources = await Native.getDesktopSources();
            const selection = await openScreenPicker(sources);
            if (!selection) return updateHostStatus();

            localScreenStream = await captureScreen(selection);
            localScreenPreview.srcObject = localScreenStream;
            localScreenPreview.style.display = "block";
            localScreenPreview.play().catch(() => { });

            hostScreenPeer = new Peer(`${SCREEN_PREFIX}${currentUser.id}`, { config: ICE_CONFIG });

            hostScreenPeer.on("open", () => {
                screenLiveText = `Tela (${selection.height}p ${selection.fps}fps)`;
                screenBtn.style.display = "none";
                stopScreenBtn.style.display = "inline-block";
                updateHostStatus();
            });

            hostScreenPeer.on("call", (call: MediaConnection) => {
                call.answer(localScreenStream!);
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

    camBtn.onclick = async () => {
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

            localCamPreview.srcObject = localCamStream;
            localCamPreview.style.display = "block";
            localCamPreview.play().catch(() => { });

            hostCamPeer = new Peer(`${CAM_PREFIX}${currentUser.id}`, { config: ICE_CONFIG });

            hostCamPeer.on("open", () => {
                camLiveText = `Câmera (${selection.height}p)`;
                camBtn.style.display = "none";
                stopCamBtn.style.display = "inline-block";
                updateHostStatus();
            });

            hostCamPeer.on("call", (call: MediaConnection) => {
                call.answer(localCamStream!);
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
        if (reconnectInterval) {
            clearInterval(reconnectInterval);
            reconnectInterval = null;
        }
        watchScreenPeer?.destroy();
        watchCamPeer?.destroy();

        currentTarget = target;
        focusedTile = "none";
        streamerNameEl.textContent = target.name;
        setWatchStatus(`Conectando a ${target.name}...`);

        let hasScreen = false;
        let hasCam = false;
        let tryingScreen = false;
        let tryingCam = false;
        let initialAttempts = 0;

        const checkConnected = () => {
            if (hasScreen || hasCam) {
                stageEl.style.display = "block";
                watchBtn.style.display = "none";
                stopWatchBtn.style.display = "inline-block";
                const active = [hasScreen ? "Tela" : "", hasCam ? "Câmera" : ""].filter(Boolean).join(" + ");
                setWatchStatus(`Assistindo ${target.name} (${active})`);
                applyStageLayout();
            }
        };

        const checkInitialFail = () => {
            initialAttempts++;
            if (initialAttempts >= 2 && !hasScreen && !hasCam && stageEl.style.display === "none") {
                stopWatching(`${target.name} não está transmitindo tela nem câmera.`);
            }
        };

        const tryConnectScreen = () => {
            if (hasScreen || tryingScreen || !currentTarget) return;
            tryingScreen = true;

            watchScreenPeer?.destroy();
            watchScreenPeer = new Peer({ config: ICE_CONFIG });

            watchScreenPeer.on("open", () => {
                const call = watchScreenPeer!.call(`${SCREEN_PREFIX}${target.id}`, createDummyStream());

                call.on("stream", remoteStream => {
                    hasScreen = true;
                    tryingScreen = false;
                    screenVideoEl.srcObject = remoteStream;
                    screenVideoEl.muted = false;
                    screenVideoEl.volume = Number(volSlider.value);
                    muteBtn.innerHTML = screenVideoEl.volume === 0 ? ICON_VOL_OFF : ICON_VOL_ON;
                    screenVideoEl.style.display = "block";
                    screenVideoEl.play().catch(() => { });
                    checkConnected();
                });

                call.on("close", () => {
                    hasScreen = false;
                    tryingScreen = false;
                    screenVideoEl.srcObject = null;
                    screenVideoEl.style.display = "none";
                    if (!hasCam) stopWatching("Transmissão encerrada.");
                    else checkConnected();
                });

                call.on("error", () => {
                    tryingScreen = false;
                });
            });

            watchScreenPeer.on("error", () => {
                tryingScreen = false;
                checkInitialFail();
            });
        };

        const tryConnectCam = () => {
            if (hasCam || tryingCam || !currentTarget) return;
            tryingCam = true;

            watchCamPeer?.destroy();
            watchCamPeer = new Peer({ config: ICE_CONFIG });

            watchCamPeer.on("open", () => {
                const call = watchCamPeer!.call(`${CAM_PREFIX}${target.id}`, createDummyStream());

                call.on("stream", remoteStream => {
                    hasCam = true;
                    tryingCam = false;
                    camVideoEl.srcObject = remoteStream;
                    camVideoEl.muted = true;
                    camVideoEl.style.display = "block";
                    camVideoEl.play().catch(() => { });
                    checkConnected();
                });

                call.on("close", () => {
                    hasCam = false;
                    tryingCam = false;
                    camVideoEl.srcObject = null;
                    camVideoEl.style.display = "none";
                    if (!hasScreen) stopWatching("Transmissão encerrada.");
                    else checkConnected();
                });

                call.on("error", () => {
                    tryingCam = false;
                });
            });

            watchCamPeer.on("error", () => {
                tryingCam = false;
                checkInitialFail();
            });
        };

        tryConnectScreen();
        tryConnectCam();

        reconnectInterval = window.setInterval(() => {
            if (!currentTarget || stageEl.style.display === "none") return;
            if (!hasScreen) tryConnectScreen();
            if (!hasCam) tryConnectCam();
        }, 3000);
    };

    scannerPeer = new Peer({ config: ICE_CONFIG });
    scannerPeer.on("error", () => { });

    let isScanning = false;
    const scanCallMembers = async () => {
        if (isScanning || !scannerPeer || !scannerPeer.open) return;

        const members = getCurrentCallMembers();
        if (members.length === 0) {
            liveBar.style.display = "none";
            headerBadge.style.display = "none";
            return;
        }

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

            const liveMembers = results.filter(r => r.screen || r.cam);

            if (liveMembers.length === 0) {
                liveBar.style.display = "none";
                headerBadge.style.display = "none";
            } else {
                headerBadge.textContent = `${liveMembers.length} ao vivo`;
                headerBadge.style.display = "inline-block";
                liveBar.style.display = "flex";
                liveList.innerHTML = "";

                liveMembers.forEach(m => {
                    const tags = [m.screen ? "Tela" : "", m.cam ? "Cam" : ""].filter(Boolean).join("+");
                    const btn = document.createElement("button");
                    btn.textContent = `▶ ${m.name} (${tags})`;
                    Object.assign(btn.style, {
                        background: "#23a559",
                        color: "white",
                        border: "none",
                        padding: "4px 8px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        fontSize: "11px",
                        fontWeight: "600"
                    });
                    btn.onclick = () => connectToTarget({ id: m.id, name: m.name });
                    liveList.appendChild(btn);
                });
            }
        } finally {
            isScanning = false;
        }
    };

    scanInterval = window.setInterval(scanCallMembers, 8000);

    watchBtn.onclick = async () => {
        const members = getCurrentCallMembers();
        const target = await openWatchPicker(members);
        if (!target) return;
        connectToTarget(target);
    };

    refreshBtn.onclick = () => {
        if (currentTarget) connectToTarget(currentTarget);
    };

    stopScreenBtn.onclick = () => stopScreenHost();
    stopCamBtn.onclick = () => stopCamHost();
    stopWatchBtn.onclick = () => stopWatching();
}

export default definePlugin({
    name: "P2PScreenShare",
    description: "Transmissão de tela e câmera P2P via WebRTC independente dos servidores do Discord.",
    authors: [{ name: "Você", id: 0n }],

    start() {
        createOverlayUI();
    },

    stop() {
        if (scanInterval) {
            clearInterval(scanInterval);
            scanInterval = null;
        }
        if (reconnectInterval) {
            clearInterval(reconnectInterval);
            reconnectInterval = null;
        }
        if (document.pictureInPictureElement) {
            document.exitPictureInPicture().catch(() => { });
        }
        localScreenStream?.getTracks().forEach(t => t.stop());
        localCamStream?.getTracks().forEach(t => t.stop());
        hostScreenPeer?.destroy();
        hostCamPeer?.destroy();
        watchScreenPeer?.destroy();
        watchCamPeer?.destroy();
        scannerPeer?.destroy();
        cleanupDrag?.();
        cleanupDrag = null;
        uiContainer?.remove();
    }
});