import definePlugin, { PluginNative } from "@utils/types";
import { SelectedChannelStore, UserStore, VoiceStateStore } from "@webpack/common";
import Peer, { MediaConnection } from "peerjs";

const Native = VencordNative.pluginHelpers.P2PScreenShare as PluginNative<typeof import("./native")>;

let hostPeer: Peer | null = null;
let watchPeer: Peer | null = null;
let localStream: MediaStream | null = null;
let uiContainer: HTMLDivElement | null = null;
let cleanupDrag: (() => void) | null = null;

const PEER_PREFIX = "vencord-p2p-stream-";

interface DesktopSource {
    id: string;
    name: string;
    thumbnail: string;
}

interface PickerResult {
    sourceId: string;
    audioMode: string;
    width: number;
    height: number;
    fps: number;
}

interface CallMember {
    id: string;
    name: string;
    avatarUrl: string;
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
        header.innerHTML = `<strong style="font-size:15px;">Assistir transmissão na call</strong>`;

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

// Modal com seletor de tela/janela + áudio + qualidade
async function openSourcePicker(sources: DesktopSource[]): Promise<PickerResult | null> {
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
            borderRadius: "4px"
        };

        const header = document.createElement("div");
        header.style.display = "flex";
        header.style.justifyContent = "space-between";
        header.style.alignItems = "center";
        header.innerHTML = `<strong style="font-size:16px;">Configurar Transmissão</strong>`;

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
        Object.assign(audioSelect.style, selectStyle, {
            flex: "1",
            minWidth: "0",
            maxWidth: "100%",
            textOverflow: "ellipsis",
            overflow: "hidden"
        });
        audioSelect.innerHTML = `
            <option value="system">Áudio do Sistema (Tudo)</option>
            <option value="none">Sem áudio</option>
            ${audioInputs.map(d => `<option value="${d.deviceId}">${d.label || "Entrada de Áudio"}</option>`).join("")}
        `;

        audioBar.innerHTML = `<span style="flex-shrink:0;">Áudio:</span>`;
        audioBar.appendChild(audioSelect);

        const qualityBar = document.createElement("div");
        qualityBar.style.display = "flex";
        qualityBar.style.alignItems = "center";
        qualityBar.style.gap = "12px";
        qualityBar.style.fontSize = "13px";

        const resSelect = document.createElement("select");
        Object.assign(resSelect.style, selectStyle, { flex: "1" });
        resSelect.innerHTML = `
            <option value="1280x720">720p (HD - Mais leve)</option>
            <option value="1920x1080" selected>1080p (Full HD)</option>
            <option value="2560x1440">1440p (2K - Exige mais upload)</option>
        `;

        const fpsSelect = document.createElement("select");
        Object.assign(fpsSelect.style, selectStyle, { width: "120px" });
        fpsSelect.innerHTML = `
            <option value="15">15 FPS</option>
            <option value="30" selected>30 FPS</option>
            <option value="60">60 FPS</option>
        `;

        const resLabel = document.createElement("span");
        resLabel.textContent = "Resolução:";
        const fpsLabel = document.createElement("span");
        fpsLabel.textContent = "FPS:";

        qualityBar.append(resLabel, resSelect, fpsLabel, fpsSelect);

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

async function captureSelectedSource(selection: PickerResult): Promise<MediaStream> {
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
                mandatory: {
                    chromeMediaSource: "desktop"
                }
            },
            video: videoConstraints
        });
    } else {
        const videoStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: videoConstraints
        });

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

            stream = new MediaStream([
                ...videoStream.getVideoTracks(),
                ...audioStream.getAudioTracks()
            ]);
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

        const newLeft = Math.max(0, Math.min(e.clientX - offsetX, maxX));
        const newTop = Math.max(0, Math.min(e.clientY - offsetY, maxY));

        container.style.left = `${newLeft}px`;
        container.style.top = `${newTop}px`;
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

// Cria um stream falso com vídeo + áudio silencioso para negociar áudio no WebRTC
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
        borderRadius: "8px",
        boxShadow: "0 6px 20px rgba(0,0,0,0.6)",
        display: "flex",
        flexDirection: "column",
        fontFamily: "sans-serif",
        fontSize: "13px",
        border: "1px solid #313338",
        userSelect: "none",
        overflow: "hidden"
    });

    uiContainer.innerHTML = `
        <div id="p2p-drag-handle" style="display:flex; justify-content:space-between; align-items:center; gap:12px; padding:6px 10px; background:#2b2d31; cursor:grab; border-bottom:1px solid #313338;">
            <span style="font-size:12px; font-weight:600; color:#b5bac1;">⋮⋮ P2P Stream</span>
            <button id="p2p-min-btn" title="Minimizar/Expandir" style="background:transparent; color:#b5bac1; border:none; cursor:pointer; font-size:14px; line-height:1; padding:0 4px;">—</button>
        </div>

        <div id="p2p-body" style="padding:10px; display:flex; flex-direction:column; gap:8px;">
            <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                <button id="p2p-start-btn" style="background:#5865f2; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:500;">Transmitir</button>
                <button id="p2p-stop-host-btn" style="background:#da373c; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:500; display:none;">Parar Live</button>

                <button id="p2p-watch-btn" style="background:#23a559; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:500;">Assistir</button>
                <button id="p2p-stop-watch-btn" style="background:#da373c; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:500; display:none;">Fechar Player</button>

                <button id="p2p-pip-btn" title="Abrir em janela flutuante (Pop-out)" style="background:#313338; color:#dbdee1; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; display:none;">⧉ Pop-out</button>
                <button id="p2p-fs-btn" title="Tela Cheia" style="background:#313338; color:#dbdee1; border:none; padding:6px 10px; border-radius:4px; cursor:pointer; display:none;">⛶ Tela Cheia</button>
            </div>

            <div style="display:flex; flex-direction:column; gap:2px; font-size:11px; color:#949ba4; user-select:text;">
                <div id="p2p-host-status">Live: Inativa</div>
                <div id="p2p-watch-status" style="display:none;"></div>
            </div>

            <div id="p2p-video-wrapper" style="display:none; resize:both; overflow:hidden; width:540px; height:304px; min-width:260px; min-height:160px; max-width:90vw; max-height:80vh; background:black; border-radius:6px; border:1px solid #3f4147;">
                <video id="p2p-video" autoplay playsinline controls style="width:100%; height:100%; object-fit:contain; display:block;"></video>
            </div>
        </div>
    `;

    document.body.appendChild(uiContainer);

    const dragHandle = uiContainer.querySelector("#p2p-drag-handle") as HTMLDivElement;
    const minBtn = uiContainer.querySelector("#p2p-min-btn") as HTMLButtonElement;
    const bodyEl = uiContainer.querySelector("#p2p-body") as HTMLDivElement;

    const startBtn = uiContainer.querySelector("#p2p-start-btn") as HTMLButtonElement;
    const stopHostBtn = uiContainer.querySelector("#p2p-stop-host-btn") as HTMLButtonElement;
    const watchBtn = uiContainer.querySelector("#p2p-watch-btn") as HTMLButtonElement;
    const stopWatchBtn = uiContainer.querySelector("#p2p-stop-watch-btn") as HTMLButtonElement;
    const pipBtn = uiContainer.querySelector("#p2p-pip-btn") as HTMLButtonElement;
    const fsBtn = uiContainer.querySelector("#p2p-fs-btn") as HTMLButtonElement;

    const hostStatusEl = uiContainer.querySelector("#p2p-host-status") as HTMLDivElement;
    const watchStatusEl = uiContainer.querySelector("#p2p-watch-status") as HTMLDivElement;
    const videoWrapper = uiContainer.querySelector("#p2p-video-wrapper") as HTMLDivElement;
    const videoEl = uiContainer.querySelector("#p2p-video") as HTMLVideoElement;

    cleanupDrag = makeDraggable(uiContainer, dragHandle);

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
            } else if (videoEl.srcObject) {
                await videoEl.requestPictureInPicture();
            }
        } catch (err) {
            console.error("[P2PScreenShare] Erro no Pop-out:", err);
        }
    };

    fsBtn.onclick = () => {
        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            videoEl.requestFullscreen().catch(() => { });
        }
    };

    const setHostStatus = (msg: string) => {
        hostStatusEl.textContent = msg;
    };

    const setWatchStatus = (msg: string) => {
        watchStatusEl.textContent = msg;
        watchStatusEl.style.display = msg ? "block" : "none";
    };

    const stopHosting = (msg = "Live: Inativa") => {
        localStream?.getTracks().forEach(track => track.stop());
        localStream = null;
        hostPeer?.destroy();
        hostPeer = null;

        startBtn.style.display = "inline-block";
        stopHostBtn.style.display = "none";
        setHostStatus(msg);
    };

    const stopWatching = (msg = "") => {
        if (document.pictureInPictureElement === videoEl) {
            document.exitPictureInPicture().catch(() => { });
        }
        watchPeer?.destroy();
        watchPeer = null;

        videoEl.srcObject = null;
        videoWrapper.style.display = "none";
        pipBtn.style.display = "none";
        fsBtn.style.display = "none";
        watchBtn.style.display = "inline-block";
        stopWatchBtn.style.display = "none";
        setWatchStatus(msg);
    };

    startBtn.onclick = async () => {
        try {
            const currentUser = UserStore.getCurrentUser();
            if (!currentUser) return setHostStatus("Live: Usuário não identificado.");

            setHostStatus("Live: Listando telas...");
            const sources = await Native.getDesktopSources();

            const selection = await openSourcePicker(sources);
            if (!selection) return setHostStatus("Live: Inativa");

            setHostStatus(`Live: Capturando (${selection.height}p @ ${selection.fps}fps)...`);
            localStream = await captureSelectedSource(selection);

            setHostStatus("Live: Conectando ao PeerJS...");
            const myPeerId = `${PEER_PREFIX}${currentUser.id}`;
            hostPeer = new Peer(myPeerId, {
                config: {
                    iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
                }
            });

            hostPeer.on("open", () => {
                setHostStatus(`Live: Transmitindo (${selection.height}p ${selection.fps}fps)`);
                startBtn.style.display = "none";
                stopHostBtn.style.display = "inline-block";
            });

            hostPeer.on("call", (call: MediaConnection) => {
                call.answer(localStream!);
                setHostStatus(`Live: Transmitindo (${selection.height}p ${selection.fps}fps) • Amigo conectado!`);
            });

            hostPeer.on("error", err => {
                stopHosting(`Live: Erro PeerJS (${err.type})`);
                console.error("[P2PScreenShare] Host PeerJS Error:", err);
            });

            localStream.getVideoTracks()[0].onended = () => stopHosting();

        } catch (err: any) {
            stopHosting(`Live: Erro (${err?.message || err})`);
            console.error("[P2PScreenShare]", err);
        }
    };

    watchBtn.onclick = async () => {
        const members = getCurrentCallMembers();
        const target = await openWatchPicker(members);
        if (!target) return;

        stopWatching(`Player: Conectando a ${target.name}...`);

        watchPeer = new Peer({
            config: {
                iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
            }
        });

        watchPeer.on("open", () => {
            const dummyStream = createDummyStream();
            const call = watchPeer!.call(`${PEER_PREFIX}${target.id}`, dummyStream);

            call.on("stream", (remoteStream: MediaStream) => {
                videoEl.srcObject = remoteStream;
                videoEl.muted = false;
                videoEl.volume = 1;
                videoWrapper.style.display = "block";
                pipBtn.style.display = "inline-block";
                fsBtn.style.display = "inline-block";
                watchBtn.style.display = "none";
                stopWatchBtn.style.display = "inline-block";
                videoEl.play().catch(err => console.warn("[P2PScreenShare] Autoplay:", err));
                setWatchStatus(`Player: Assistindo ${target.name}`);
            });

            call.on("close", () => stopWatching("Player: Transmissão encerrada."));
            call.on("error", err => stopWatching(`Player: Erro (${err.message})`));
        });

        watchPeer.on("error", err => {
            if (err.type === "peer-unavailable") {
                stopWatching(`Player: ${target.name} não está transmitindo.`);
            } else {
                stopWatching(`Player: Erro PeerJS (${err.type})`);
            }
        });
    };

    stopHostBtn.onclick = () => stopHosting();
    stopWatchBtn.onclick = () => stopWatching();
}

export default definePlugin({
    name: "P2PScreenShare",
    description: "Transmissão de tela P2P via WebRTC independente dos servidores do Discord.",
    authors: [{ name: "Você", id: 0n }],

    start() {
        createOverlayUI();
    },

    stop() {
        if (document.pictureInPictureElement) {
            document.exitPictureInPicture().catch(() => { });
        }
        localStream?.getTracks().forEach(track => track.stop());
        hostPeer?.destroy();
        watchPeer?.destroy();
        cleanupDrag?.();
        cleanupDrag = null;
        uiContainer?.remove();
    }
});