import { desktopCapturer, IpcMainInvokeEvent } from "electron";

export async function getDesktopSources(_: IpcMainInvokeEvent) {
    const sources = await desktopCapturer.getSources({
        types: ["window", "screen"],
        thumbnailSize: { width: 320, height: 180 }
    });

    return sources.map(source => ({
        id: source.id,
        name: source.name,
        thumbnail: source.thumbnail.toDataURL()
    }));
}