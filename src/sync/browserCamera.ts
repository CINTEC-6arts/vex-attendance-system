import jsQR from "jsqr";

export type SyncCameraOptions = {
    deviceId?: string;
    video: HTMLVideoElement;
    select: HTMLSelectElement;
    selectWrap: HTMLElement;
    live?: boolean;
    canContinue?: () => boolean;
    onCameraFailure?: () => void;
    onCameraEnded?: () => void;
};

export class BrowserSyncCamera {
    private stream: MediaStream | null = null;
    private requestId = 0;
    private scanLoopActive = false;
    private liveScanLoopActive = false;
    private lockedOrientation: OrientationLockType | null = null;
    private activeVideo: HTMLVideoElement | null = null;

    get mediaStream(): MediaStream | null {
        return this.stream;
    }

    isScanning(live: boolean): boolean {
        return live ? this.liveScanLoopActive : this.scanLoopActive;
    }

    stop(): void {
        this.requestId += 1;
        this.scanLoopActive = false;
        this.liveScanLoopActive = false;
        this.stream?.getTracks().forEach((track) => track.stop());
        this.stream = null;
        if (this.activeVideo) this.activeVideo.srcObject = null;
        this.activeVideo = null;
    }

    async lockOrientation(): Promise<void> {
        const orientation = screen.orientation;
        if (!orientation?.lock) return;
        const lockType: OrientationLockType = orientation.type.startsWith("landscape") ? "landscape" : "portrait";
        try {
            await orientation.lock(lockType);
            this.lockedOrientation = lockType;
        } catch (orientationError) {
            console.warn("Screen orientation could not be locked for QR sync.", orientationError);
        }
    }

    unlockOrientation(): void {
        if (!this.lockedOrientation) return;
        screen.orientation.unlock();
        this.lockedOrientation = null;
    }

    async start(options: SyncCameraOptions): Promise<void> {
        this.stop();
        const requestId = this.requestId;
        const {
            deviceId,
            video,
            select,
            selectWrap,
            live = false,
            canContinue = () => true,
            onCameraFailure,
            onCameraEnded,
        } = options;
        try {
            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error("Camera access is not available in this browser or page context.");
            }
            const videoConstraints: MediaTrackConstraints = {
                width: { ideal: 1280 },
                height: { ideal: 720 },
            };
            if (deviceId) videoConstraints.deviceId = { exact: deviceId };
            else videoConstraints.facingMode = { ideal: "environment" };
            const acquiredStream = await navigator.mediaDevices.getUserMedia({
                video: videoConstraints,
            });
            if (requestId !== this.requestId || !canContinue()) {
                acquiredStream.getTracks().forEach((track) => track.stop());
                return;
            }
            this.stream = acquiredStream;
            this.activeVideo = video;
            const activeStream = acquiredStream;
            activeStream.getVideoTracks()[0]?.addEventListener("ended", () => {
                if (this.stream !== activeStream) return;
                this.stop();
                video.hidden = true;
                onCameraEnded?.();
            });
            video.srcObject = activeStream;
            await video.play();
            if (requestId !== this.requestId) return;
            let devices: MediaDeviceInfo[] = [];
            try {
                devices = (await navigator.mediaDevices.enumerateDevices())
                    .filter((device) => device.kind === "videoinput");
            } catch (enumerateError) {
                console.warn("Available cameras could not be listed.", enumerateError);
            }
            if (requestId !== this.requestId) return;
            const selectedId = activeStream.getVideoTracks()[0]?.getSettings().deviceId || deviceId || "";
            select.replaceChildren(...devices.map((device, index) => {
                const option = new Option(device.label || `Camera ${index + 1}`, device.deviceId);
                option.selected = device.deviceId === selectedId;
                return option;
            }));
            selectWrap.hidden = devices.length < 2;
            if (live) this.liveScanLoopActive = true;
            else this.scanLoopActive = true;
        } catch (cameraError) {
            if (requestId !== this.requestId) return;
            this.stop();
            video.hidden = true;
            onCameraFailure?.();
            throw cameraError;
        }
    }

    async detectQrCode(
        video: HTMLVideoElement,
        detector: BarcodeDetector | null,
        canvas: HTMLCanvasElement,
        context: CanvasRenderingContext2D | null,
    ): Promise<string | undefined> {
        if (detector) {
            const codes = await detector.detect(video);
            const detected = codes[0]?.rawValue;
            if (detected) return detected;
        }
        if (!context) return undefined;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        return jsQR(image.data, image.width, image.height)?.data;
    }

    detectLiveQrCode(
        video: HTMLVideoElement,
        canvas: HTMLCanvasElement,
        context: CanvasRenderingContext2D | null,
    ): { data: string; bytes: Uint8Array } | undefined {
        if (!context) return undefined;
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const image = context.getImageData(0, 0, canvas.width, canvas.height);
        const detected = jsQR(image.data, image.width, image.height);
        return detected
            ? { data: detected.data, bytes: Uint8Array.from(detected.binaryData) }
            : undefined;
    }
}
