import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { pack } from "../lib/pack";
import type { UnpackedEventData } from "../lib/types";

const root = path.resolve(import.meta.dir, "..");
const eventId = "live-sync-lab";
const eventName = "Local WebRTC Sync Lab";
const confidentialPassword = "lab-confidential-password";
const permissivePassword = "lab-permissive-password";
const statusKey = `${eventId}:0001A:ES:Student Alpha`;
const secondStatusKey = `${eventId}:0001A:ES:Student Beta`;
const inspectionKey = `${eventId}:0001A:ES`;
const cameraAndFaultBootstrap = String.raw`(() => {
    const cameras = [];
    const mediaDevices = navigator.mediaDevices || {};
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: mediaDevices });
    Object.defineProperty(mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
            const canvas = document.createElement("canvas");
            canvas.width = 800;
            canvas.height = 800;
            const context = canvas.getContext("2d");
            context.fillStyle = "#fff";
            context.fillRect(0, 0, canvas.width, canvas.height);
            const stream = canvas.captureStream(10);
            cameras.push({ canvas, context, stream });
            return stream;
        },
    });
    Object.defineProperty(mediaDevices, "enumerateDevices", {
        configurable: true,
        value: async () => [],
    });
    const drops = [];
    const delays = [];
    const duplicates = [];
    const replacements = [];
    const droppedMessages = [];
    const modifiedMessages = [];
    const sentMessages = [];
    let relayRequested = false;
    let heartbeatsSilenced = false;
    const originalSend = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data) {
        if (typeof data === "string") {
            sentMessages.push(data.slice(0, 80));
            const replaceIndex = replacements.findIndex((rule) => data.startsWith(rule.prefix));
            if (replaceIndex !== -1) {
                const [rule] = replacements.splice(replaceIndex, 1);
                modifiedMessages.push(data.slice(0, 80));
                data = rule.replacement;
            }

            const dropIndex = drops.findIndex((rule) => data.startsWith(rule.prefix));
            if (dropIndex !== -1) {
                const rule = drops[dropIndex];
                if (rule.remaining !== Infinity) rule.remaining -= 1;
                droppedMessages.push(data.slice(0, 80));
                if (rule.remaining <= 0) drops.splice(dropIndex, 1);
                return;
            }

            const delayIndex = delays.findIndex((rule) => data.startsWith(rule.prefix));
            if (delayIndex !== -1) {
                const [rule] = delays.splice(delayIndex, 1);
                window.setTimeout(() => {
                    if (this.readyState === "open") originalSend.call(this, data);
                }, rule.milliseconds);
                return;
            }

            const duplicateIndex = duplicates.findIndex((rule) => data.startsWith(rule.prefix));
            if (duplicateIndex !== -1) {
                duplicates.splice(duplicateIndex, 1);
                originalSend.call(this, data);
                originalSend.call(this, data);
                return;
            }
        }
        return originalSend.call(this, data);
    };

    const originalSetInterval = window.setInterval.bind(window);
    window.setInterval = (callback, milliseconds, ...args) => originalSetInterval(
        callback,
        milliseconds === 30000 ? 300 : milliseconds === 5000 ? 50 : milliseconds,
        ...args,
    );
    const originalSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = (callback, milliseconds, ...args) => originalSetTimeout(
        callback,
        milliseconds === 15000 ? 150 : milliseconds,
        ...args,
    );

    let clockStartedAt = 0;
    let clockBase = 0;
    let clockFactor = 1;
    const realDateNow = Date.now.bind(Date);
    window.__liveSyncLab = {
        setQr: async (dataUrl) => {
            const camera = cameras[cameras.length - 1];
            if (!camera) throw new Error("The virtual camera has not started.");
            const image = new Image();
            image.src = dataUrl;
            await image.decode();
            const margin = 30;
            const size = Math.min(
                camera.canvas.width - margin * 2,
                camera.canvas.height - margin * 2,
            );
            camera.context.fillStyle = "#fff";
            camera.context.fillRect(0, 0, camera.canvas.width, camera.canvas.height);
            camera.context.drawImage(image, margin, margin, size, size);
            camera.stream.getVideoTracks()[0]?.requestFrame?.();
        },
        clearQr: () => {
            const camera = cameras[cameras.length - 1];
            if (!camera) return;
            camera.context.fillStyle = "#fff";
            camera.context.fillRect(0, 0, camera.canvas.width, camera.canvas.height);
            camera.stream.getVideoTracks()[0]?.requestFrame?.();
        },
        dropNext: (prefix) => drops.push({ prefix, remaining: 1 }),
        dropAll: (prefix) => drops.push({ prefix, remaining: Infinity }),
        delayNext: (prefix, milliseconds) => delays.push({ prefix, milliseconds }),
        duplicateNext: (prefix) => duplicates.push({ prefix }),
        replaceNext: (prefix, replacement) => replacements.push({ prefix, replacement }),
        clearFaults: () => {
            drops.length = 0;
            delays.length = 0;
            duplicates.length = 0;
            replacements.length = 0;
            heartbeatsSilenced = false;
        },
        dropped: () => [...droppedMessages],
        modified: () => [...modifiedMessages],
        sent: () => [...sentMessages],
        cameraCount: () => cameras.length,
        relayRequested: () => relayRequested,
        pauseRelay: (message = "QR relay paused") => {
            relayRequested = false;
            const button = document.querySelector("#sync-lab-relay");
            if (button) button.textContent = "Resume QR relay";
            const status = document.querySelector("#sync-lab-relay-status");
            if (status) status.textContent = message;
        },
        setRelayStatus: (message) => {
            const status = document.querySelector("#sync-lab-relay-status");
            if (status) status.textContent = message;
        },
        installPanel: (role, startRelay) => {
            relayRequested = startRelay;
            const panel = document.createElement("aside");
            panel.id = "local-sync-lab";
            panel.style.cssText = [
                "position:fixed",
                "z-index:2147483647",
                "right:12px",
                "bottom:12px",
                "width:250px",
                "padding:12px",
                "border:1px solid #475569",
                "border-radius:10px",
                "background:#111827",
                "color:#f8fafc",
                "font:13px/1.4 system-ui,sans-serif",
                "box-shadow:0 8px 28px #0008",
            ].join(";");
            const title = document.createElement("strong");
            title.textContent = role + " · Local Sync Lab";
            const relayStatus = document.createElement("p");
            relayStatus.id = "sync-lab-relay-status";
            relayStatus.textContent = startRelay ? "QR relay active" : "Waiting for host QR";
            const relayButton = document.createElement("button");
            relayButton.id = "sync-lab-relay";
            relayButton.textContent = startRelay ? "Pause QR relay" : "Resume QR relay";
            const messageType = document.createElement("select");
            messageType.setAttribute("aria-label", "Outgoing message fault");
            [
                ["vex-sync:", "Sync snapshot"],
                ["vex-auth-response:", "Confidential proof"],
                ["vex-live:heartbeat", "Heartbeat"],
                ["vex-live:pong", "Probe response"],
            ].forEach(([value, label]) => {
                const option = document.createElement("option");
                option.value = value;
                option.textContent = label;
                messageType.append(option);
            });
            const action = (label, callback) => {
                const button = document.createElement("button");
                button.type = "button";
                button.textContent = label;
                button.style.cssText = "margin:4px 4px 0 0;padding:5px 8px";
                button.addEventListener("click", callback);
                return button;
            };
            const dropButton = action("Drop next", () => {
                drops.push({ prefix: messageType.value, remaining: 1 });
            });
            const duplicateButton = action("Duplicate next", () => {
                duplicates.push({ prefix: messageType.value });
            });
            const delayButton = action("Delay next 2s", () => {
                delays.push({ prefix: messageType.value, milliseconds: 2000 });
            });
            const heartbeatButton = action("Silence heartbeats", () => {
                heartbeatsSilenced = !heartbeatsSilenced;
                for (let index = drops.length - 1; index >= 0; index -= 1) {
                    if (drops[index].prefix === "vex-live:heartbeat"
                        || drops[index].prefix === "vex-live:pong") drops.splice(index, 1);
                }
                if (heartbeatsSilenced) {
                    drops.push({ prefix: "vex-live:heartbeat", remaining: Infinity });
                    drops.push({ prefix: "vex-live:pong", remaining: Infinity });
                    heartbeatButton.textContent = "Resume heartbeats";
                } else {
                    heartbeatButton.textContent = "Silence heartbeats";
                }
            });
            const corruptProofButton = action("Corrupt next proof", () => {
                replacements.push({
                    prefix: "vex-auth-response:",
                    replacement: "vex-auth-response:invalid",
                });
            });
            const clearFaultsButton = action("Clear faults", () => {
                drops.length = 0;
                delays.length = 0;
                duplicates.length = 0;
                replacements.length = 0;
                heartbeatsSilenced = false;
                heartbeatButton.textContent = "Silence heartbeats";
            });
            let clockAccelerated = false;
            const clockButton = action("Accelerate hub time", () => {
                if (role !== "HUB") return;
                clockAccelerated = !clockAccelerated;
                window.__liveSyncLab.accelerateClock(clockAccelerated ? 100 : 1);
                clockButton.textContent = clockAccelerated ? "Restore hub time" : "Accelerate hub time";
            });
            relayButton.type = "button";
            relayButton.addEventListener("click", () => {
                relayRequested = !relayRequested;
                relayButton.textContent = relayRequested ? "Pause QR relay" : "Resume QR relay";
                relayStatus.textContent = relayRequested ? "QR relay active" : "QR relay paused";
            });
            panel.append(
                title,
                relayStatus,
                relayButton,
                document.createElement("br"),
                messageType,
                dropButton,
                duplicateButton,
                delayButton,
                heartbeatButton,
                corruptProofButton,
                clearFaultsButton,
                ...(role === "HUB" ? [clockButton] : []),
            );
            document.body.append(panel);
        },
        accelerateClock: (factor) => {
            clockStartedAt = performance.now();
            clockBase = realDateNow();
            clockFactor = factor;
            Date.now = () => clockBase + (performance.now() - clockStartedAt) * clockFactor;
        },
    };
})();`;

declare global {
    interface Window {
        __liveSyncLab: {
            setQr(dataUrl: string): Promise<void>;
            clearQr(): void;
            dropNext(prefix: string): void;
            dropAll(prefix: string): void;
            delayNext(prefix: string, milliseconds: number): void;
            duplicateNext(prefix: string): void;
            replaceNext(prefix: string, replacement: string): void;
            dropped(): string[];
            modified(): string[];
            sent(): string[];
            cameraCount(): number;
            clearFaults(): void;
            relayRequested(): boolean;
            pauseRelay(message?: string): void;
            setRelayStatus(message: string): void;
            installPanel(role: string, startRelay: boolean): void;
            accelerateClock(factor: number): void;
        };
    }
}

type Lab = {
    browser: Browser;
    guestBrowser?: Browser;
    baseUrl: string;
};

async function buildTestApp(outputDir: string): Promise<void> {
    const process = Bun.spawn({
        cmd: [
            "bun",
            "build",
            "index.html",
            "src/argon2Worker.ts",
            `--outdir=${outputDir}`,
            "--sourcemap=external",
            "--minify",
        ],
        cwd: root,
        stdout: "inherit",
        stderr: "inherit",
    });
    const exitCode = await process.exited;
    if (exitCode !== 0) throw new Error(`The isolated test app build failed with exit code ${exitCode}.`);
}

async function prepareApp(outputDir: string): Promise<void> {
    await buildTestApp(outputDir);
    const sourceDir = path.join(outputDir, "fixture-source");
    const eventDir = path.join(sourceDir, eventId);
    const dataDir = path.join(outputDir, "data");
    await fs.promises.mkdir(eventDir, { recursive: true });
    await fs.promises.mkdir(dataDir, { recursive: true });
    const rows = [
        "team_code,division,organisation,name,school,image,submittedStudentProof,submittedConsentForm,withinDivisionAgeRange",
        "0001A,ES,Sync Lab Org,Student Alpha,Lab School,,yes,yes,yes",
        "0001A,ES,Sync Lab Org,Student Beta,Lab School,,yes,yes,yes",
        "0002B,MS,Sync Lab Org Two,Student Gamma,Lab School,,yes,yes,yes",
    ];
    await fs.promises.writeFile(path.join(eventDir, "data.csv"), rows.join("\n"), "utf8");
    const eventData: UnpackedEventData = {
        eventName,
        dirName: eventId,
        confidentialPassword,
        permissivePassword,
    };
    const packed = await pack(eventData, sourceDir, dataDir);
    await fs.promises.writeFile(path.join(dataDir, "dataList.json"), JSON.stringify([packed]), "utf8");
    await fs.promises.rm(sourceDir, { recursive: true, force: true });
}

async function startLab(
    outputDir: string,
    interactive: boolean = false,
): Promise<Lab & { close(): Promise<void> }> {
    await prepareApp(outputDir);
    const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
            const pathname = decodeURIComponent(new URL(request.url).pathname);
            const requestedPath = pathname === "/" ? "/index.html" : pathname;
            const filePath = path.resolve(outputDir, `.${requestedPath}`);
            if (!filePath.startsWith(`${path.resolve(outputDir)}${path.sep}`)) {
                return new Response("Not found", { status: 404 });
            }
            const file = Bun.file(filePath);
            if (!(await file.exists())) return new Response("Not found", { status: 404 });
            return new Response(file);
        },
    });
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    const launchOptions = {
        headless: !interactive,
        ...(executablePath ? { executablePath } : {}),
        args: [
            "--autoplay-policy=no-user-gesture-required",
            ...(interactive ? ["--window-size=1000,900", "--window-position=0,0"] : []),
        ],
    };
    const browser = await chromium.launch(launchOptions);
    const guestBrowser = interactive
        ? await chromium.launch({
            ...launchOptions,
            args: [
                "--autoplay-policy=no-user-gesture-required",
                "--window-size=1000,900",
                "--window-position=1000,0",
            ],
        })
        : undefined;
    return {
        browser,
        guestBrowser,
        baseUrl: server.url.href,
        close: async () => {
            await guestBrowser?.close();
            await browser.close();
            server.stop(true);
        },
    };
}

async function createPage(
    lab: Lab,
    password: string,
    role: "host" | "guest" = "host",
    initialAttendance?: { key: string; status: "present" | "absent" },
): Promise<{ context: BrowserContext; page: Page }> {
    const browser = role === "guest" && lab.guestBrowser ? lab.guestBrowser : lab.browser;
    const context = await browser.newContext({ viewport: lab.guestBrowser ? null : undefined });
    await context.addInitScript({ content: cameraAndFaultBootstrap });
    if (initialAttendance) {
        await context.addInitScript(({ key, status }) => {
            const attendance = JSON.parse(localStorage.getItem("attendance-status") || "{}");
            attendance[key] = status;
            localStorage.setItem("attendance-status", JSON.stringify(attendance));
        }, initialAttendance);
    }
    await context.route("https://**/*", (route) => {
        const hostname = new URL(route.request().url()).hostname;
        if (lab.guestBrowser
            && (hostname === "fonts.googleapis.com" || hostname === "fonts.gstatic.com")) {
            return route.continue();
        }
        return route.abort();
    });
    const page = await context.newPage();
    await page.goto(lab.baseUrl);
    await page.locator("#event-filter").selectOption(eventId);
    await page.locator("#password-dialog").waitFor({ state: "visible", timeout: 15000 });
    await page.locator("#event-password").fill(password);
    await page.locator("#submit-password").click();
    await page.locator("#password-dialog").waitFor({ state: "hidden", timeout: 30000 });
    await page.locator(".team-group").first().waitFor({ state: "visible", timeout: 15000 });
    return { context, page };
}

async function openLiveSync(page: Page, role: "host" | "guest"): Promise<void> {
    await page.locator("#sync-attendance").click();
    await page.locator("#choose-live-sync").click();
    await page.locator(role === "host" ? "#host-webrtc" : "#join-webrtc").click();
}

async function waitForQr(page: Page): Promise<void> {
    await page.waitForFunction(() => {
        const canvas = document.querySelector<HTMLCanvasElement>("#live-sync-qr");
        return Boolean(canvas && !canvas.hidden && canvas.width >= 400 && canvas.height >= 400);
    }, undefined, { timeout: 20000 });
}

async function waitForQrChange(page: Page, previousQr: string): Promise<void> {
    await page.waitForFunction(
        (previous) => {
            const canvas = document.querySelector<HTMLCanvasElement>("#live-sync-qr");
            return Boolean(canvas && !canvas.hidden && canvas.width >= 400
                && canvas.toDataURL("image/png") !== previous);
        },
        previousQr,
        { timeout: 20000 },
    );
}

async function feedQr(from: Page, to: Page): Promise<void> {
    await waitForQr(from);
    const dataUrl = await from.locator("#live-sync-qr").evaluate(
        (element) => (element as HTMLCanvasElement).toDataURL("image/png"),
    );
    await to.evaluate((qr) => window.__liveSyncLab.setQr(qr), dataUrl);
}

async function pair(
    host: Page,
    guest: Page,
    tamperProof: boolean = false,
    guestPermissive: boolean = false,
    hostAlreadyHosting: boolean = false,
): Promise<string> {
    if (!hostAlreadyHosting) await openLiveSync(host, "host");
    await waitForQr(host);
    const hostOffer = await host.locator("#live-sync-qr").evaluate(
        (element) => (element as HTMLCanvasElement).toDataURL("image/png"),
    );
    await openLiveSync(guest, "guest");
    if (tamperProof) {
        await guest.evaluate(() => {
            window.__liveSyncLab.replaceNext("vex-auth-response:", "vex-auth-response:invalid");
        });
    }
    await feedQr(host, guest);
    try {
        await guest.waitForFunction(() => {
            const canvas = document.querySelector<HTMLCanvasElement>("#live-sync-qr");
            const errorDialog = document.querySelector<HTMLDialogElement>("#error-dialog");
            return Boolean(
                (canvas && !canvas.hidden && canvas.width >= 400 && canvas.height >= 400)
                || errorDialog?.open,
            );
        }, undefined, { timeout: 10000 });
    } catch (error) {
        const diagnostics = await guest.evaluate(() => ({
            status: document.querySelector("#live-sync-status")?.textContent,
            message: document.querySelector("#live-sync-message")?.textContent,
            video: (() => {
                const video = document.querySelector<HTMLVideoElement>("#live-sync-video");
                return video ? { readyState: video.readyState, width: video.videoWidth, height: video.videoHeight } : null;
            })(),
            canvas: (() => {
                const canvas = document.querySelector<HTMLCanvasElement>("#live-sync-qr");
                return canvas ? { width: canvas.width, height: canvas.height, hidden: canvas.hidden } : null;
            })(),
            cameraCount: window.__liveSyncLab.cameraCount(),
            error: document.querySelector("#error-dialog-message")?.textContent,
        }));
        throw new Error(`Guest did not process the host offer QR: ${JSON.stringify(diagnostics)}; ${String(error)}`);
    }
    const guestError = await guest.locator("#error-dialog-message").textContent();
    if (await guest.locator("#error-dialog").evaluate((element) => (element as HTMLDialogElement).open)) {
        throw new Error(`Guest could not create its answer QR: ${guestError}`);
    }
    await waitForQr(guest);
    await feedQr(guest, host);
    await guest.waitForFunction(
        () => document.querySelector("#live-sync-status")?.textContent?.toLowerCase().includes("connected"),
        undefined,
        { timeout: 20000 },
    );
    await host.waitForFunction(
        () => document.querySelector("#live-sync-status")?.textContent?.toLowerCase().includes("connected"),
        undefined,
        { timeout: 20000 },
    );
    await guest.evaluate(() => window.__liveSyncLab.clearQr());
    if (!tamperProof) {
        if (guestPermissive) {
            await guest.waitForFunction(
                () => document.querySelector("#live-sync-status")?.textContent?.includes("inspection-only"),
                undefined,
                { timeout: 20000 },
            );
            await host.waitForFunction(
                () => window.__liveSyncLab.sent().some((message) => message.startsWith("vex-sync:")),
                undefined,
                { timeout: 20000 },
            );
        } else {
            try {
                await host.waitForFunction(
                    () => window.__liveSyncLab.sent().includes("vex-auth-accepted"),
                    undefined,
                    { timeout: 10000 },
                );
            } catch (error) {
                const diagnostics = await Promise.all([
                    host.evaluate(() => ({
                        status: document.querySelector("#live-sync-status")?.textContent,
                        sent: window.__liveSyncLab.sent(),
                    })),
                    guest.evaluate(() => ({
                        status: document.querySelector("#live-sync-status")?.textContent,
                        sent: window.__liveSyncLab.sent(),
                    })),
                ]);
                throw new Error(`Confidential guest proof was not accepted: ${JSON.stringify(diagnostics)}; ${String(error)}`);
            }
            await guest.waitForFunction(
                () => document.querySelector("#live-sync-status")?.textContent === "Connected to live host",
                undefined,
                { timeout: 10000 },
            );
        }
    }
    return hostOffer;
}

async function closeSyncDialogs(page: Page): Promise<void> {
    await page.evaluate(() => {
        document.querySelector<HTMLDialogElement>("#live-sync-success-dialog")?.close();
        document.querySelector<HTMLButtonElement>("#close-live-sync")?.click();
    });
}

async function readStorage(page: Page, key: string): Promise<Record<string, unknown>> {
    return page.evaluate((storageKey) => JSON.parse(localStorage.getItem(storageKey) || "{}") as Record<string, unknown>, key);
}

async function waitForStorageEntry(
    page: Page,
    storageName: string,
    key: string,
    expectedValue: unknown,
): Promise<void> {
    try {
        await page.waitForFunction(
            ({ store, entryKey, expected }) => {
                const storage = JSON.parse(localStorage.getItem(store) || "{}") as Record<string, unknown>;
                return storage[entryKey] === expected;
            },
            { store: storageName, entryKey: key, expected: expectedValue },
            { timeout: 10000 },
        );
    } catch (error) {
        const actual = await readStorage(page, storageName);
        throw new Error(
            `${storageName}[${key}] did not become ${JSON.stringify(expectedValue)}; actual=${JSON.stringify(actual)}; ${String(error)}`,
        );
    }
}

async function saveTeamNote(page: Page, note: string): Promise<void> {
    await page.locator('.team-group[data-team-key="0001A|ES"] [data-team-note]').click();
    await page.locator("#note-input").fill(note);
    await page.locator('#note-form button[type="submit"]').click();
}

async function clickAttendanceStatus(
    page: Page,
    status: "present" | "absent" = "present",
    studentName: string = "Student Alpha",
): Promise<void> {
    const group = page.locator('.team-group[data-team-key="0001A|ES"]');
    if (await group.evaluate((element) => element.classList.contains("collapsed"))) {
        await group.locator(".team-heading").click();
    }
    await page.locator(
        `.person-row[data-person-name="${studentName}"] [data-status="${status}"]`,
    ).click();
}

async function clickInspectionStatus(page: Page): Promise<void> {
    await page.locator('.team-group[data-team-key="0001A|ES"] [data-team-inspection]').click();
}

async function runScenario(
    name: string,
    scenario: () => Promise<void>,
    failures: string[],
    selection?: string,
): Promise<void> {
    if (selection && !name.toLowerCase().includes(selection.toLowerCase())) return;
    try {
        await scenario();
        console.log(`PASS ${name}`);
    } catch (error) {
        failures.push(name);
        console.error(`FAIL ${name}`);
        console.error(error);
    }
}

type QrRelayState = {
    lastHostQr: string;
    lastGuestQr: string;
};

async function installLocalSyncPanels(host: Page, guest: Page): Promise<void> {
    await host.evaluate(() => window.__liveSyncLab.installPanel("HUB", true));
    await guest.evaluate(() => window.__liveSyncLab.installPanel("GUEST", false));
}

async function relayLocalQrOnce(
    host: Page,
    guest: Page,
    state: QrRelayState,
): Promise<boolean> {
    const [hostRelay, guestRelay, hostConnected, guestConnected] = await Promise.all([
        host.evaluate(() => window.__liveSyncLab.relayRequested()),
        guest.evaluate(() => window.__liveSyncLab.relayRequested()),
        host.locator("#live-sync-status").textContent(),
        guest.locator("#live-sync-status").textContent(),
    ]);
    if (hostConnected?.toLowerCase().includes("connected")
        && guestConnected?.toLowerCase().includes("connected")) {
        await Promise.all([
            host.evaluate(() => window.__liveSyncLab.pauseRelay("Connected; QR relay stopped")),
            guest.evaluate(() => window.__liveSyncLab.pauseRelay("Connected; QR relay stopped")),
            guest.evaluate(() => window.__liveSyncLab.clearQr()),
        ]);
        return true;
    }
    if (!hostRelay && !guestRelay) return false;

    const hostQr = await host.locator("#live-sync-qr").evaluate(
        (element) => {
            const canvas = element as HTMLCanvasElement;
            return !canvas.hidden && canvas.width >= 400 ? canvas.toDataURL("image/png") : "";
        },
    );
    const guestCameraReady = await guest.evaluate(() => window.__liveSyncLab.cameraCount() > 0);
    if (hostQr && guestCameraReady && hostQr !== state.lastHostQr) {
        await guest.evaluate((qr) => window.__liveSyncLab.setQr(qr), hostQr);
        state.lastHostQr = hostQr;
        await Promise.all([
            host.evaluate(() => window.__liveSyncLab.setRelayStatus("Host offer relayed; waiting for guest answer")),
            guest.evaluate(() => window.__liveSyncLab.setRelayStatus("Host offer relayed; scanning")),
        ]);
    }

    const guestQr = await guest.locator("#live-sync-qr").evaluate(
        (element) => {
            const canvas = element as HTMLCanvasElement;
            return !canvas.hidden && canvas.width >= 400 ? canvas.toDataURL("image/png") : "";
        },
    );
    const hostCameraReady = await host.evaluate(() => window.__liveSyncLab.cameraCount() > 0);
    if (guestQr && hostCameraReady && guestQr !== state.lastGuestQr) {
        await host.evaluate((qr) => window.__liveSyncLab.setQr(qr), guestQr);
        state.lastGuestQr = guestQr;
        await Promise.all([
            host.evaluate(() => window.__liveSyncLab.setRelayStatus("Guest answer relayed; connecting")),
            guest.evaluate(() => window.__liveSyncLab.setRelayStatus("Guest answer relayed; connecting")),
        ]);
    }
    return false;
}

async function prepareLocalQrPair(host: Page, guest: Page): Promise<QrRelayState> {
    await openLiveSync(host, "host");
    await openLiveSync(guest, "guest");
    await installLocalSyncPanels(host, guest);
    return { lastHostQr: "", lastGuestQr: "" };
}

async function pairThroughLocalQrRelay(host: Page, guest: Page): Promise<void> {
    const state = await prepareLocalQrPair(host, guest);
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
        if (await relayLocalQrOnce(host, guest, state)) return;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const diagnostics = await Promise.all([
        host.evaluate(() => ({
            status: document.querySelector("#live-sync-status")?.textContent,
            message: document.querySelector("#live-sync-message")?.textContent,
            sent: window.__liveSyncLab.sent(),
        })),
        guest.evaluate(() => ({
            status: document.querySelector("#live-sync-status")?.textContent,
            message: document.querySelector("#live-sync-message")?.textContent,
            sent: window.__liveSyncLab.sent(),
        })),
    ]);
    throw new Error(`Local QR relay did not connect both peers: ${JSON.stringify(diagnostics)}`);
}

async function runInteractive(
    lab: Lab & { close(): Promise<void> },
    guestPermissive: boolean,
    manualPair: boolean,
): Promise<void> {
    if (!lab.guestBrowser) throw new Error("Interactive mode requires two browser instances.");
    const host = await createPage(lab, confidentialPassword, "host");
    const guest = await createPage(
        lab,
        guestPermissive ? permissivePassword : confidentialPassword,
        "guest",
    );
    let state: QrRelayState;
    if (manualPair) {
        await installLocalSyncPanels(host.page, guest.page);
        state = { lastHostQr: "", lastGuestQr: "" };
    } else {
        state = await prepareLocalQrPair(host.page, guest.page);
    }
    console.log(manualPair
        ? "The HUB and GUEST windows are ready. Start Host and Guest manually."
        : "The HUB and GUEST windows are pairing automatically.");
    console.log("The QR relay runs locally; no camera, network signalling service, or second device is used.");
    console.log(guestPermissive
        ? "The guest loaded with permissive access."
        : "Both instances loaded with confidential access.");
    console.log("Wait for both panels to show Connected; use the controls to inject faults or disconnect.");

    let relayInProgress = false;
    const relayTimer = setInterval(async () => {
        if (relayInProgress) return;
        relayInProgress = true;
        try {
            await relayLocalQrOnce(host.page, guest.page, state);
        } catch (error) {
            console.warn("Local QR relay paused after an error.", error);
            const message = error instanceof Error ? error.message : String(error);
            await Promise.all([
                host.page.evaluate((text) => window.__liveSyncLab.setRelayStatus(`Relay error: ${text}`), message),
                guest.page.evaluate((text) => window.__liveSyncLab.setRelayStatus(`Relay error: ${text}`), message),
            ]).catch((statusError: unknown) => {
                console.warn("Could not display the QR relay error.", statusError);
            });
        } finally {
            relayInProgress = false;
        }
    }, 250);
    try {
        await Promise.all([
            host.page.waitForEvent("close", { timeout: 0 }),
            guest.page.waitForEvent("close", { timeout: 0 }),
        ]);
    } finally {
        clearInterval(relayTimer);
        await Promise.all([host.context.close(), guest.context.close()]);
    }
}

async function main(): Promise<void> {
    const temporaryRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), "vex-live-sync-lab-"));
    const outputDir = path.join(temporaryRoot, "app");
    let lab: (Lab & { close(): Promise<void> }) | undefined;
    const failures: string[] = [];
    const args = new Set(Bun.argv.slice(2));
    const interactive = args.has("--interactive");
    const guestPermissive = args.has("--guest-permissive");
    const manualPair = args.has("--manual-pair");
    const selection = Bun.argv.find((arg) => arg.startsWith("--scenario="))?.slice("--scenario=".length);
    try {
        lab = await startLab(outputDir, interactive);
        if (interactive) {
            await runInteractive(lab, guestPermissive, manualPair);
            return;
        }

        await runScenario("local QR relay automatically starts Host and Guest and connects peers", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, confidentialPassword);
            try {
                await pairThroughLocalQrRelay(host.page, guest.page);
                await host.page.waitForFunction(
                    () => window.__liveSyncLab.sent().includes("vex-auth-accepted"),
                    undefined,
                    { timeout: 10000 },
                );
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        await runScenario("confidential sync, popup close, and heartbeat recovery after one dropped snapshot", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, confidentialPassword);
            try {
                await pair(host.page, guest.page);
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(guest.page);

                await host.page.evaluate(() => window.__liveSyncLab.dropNext("vex-sync:"));
                await clickAttendanceStatus(host.page);
                await waitForStorageEntry(host.page, "attendance-status", statusKey, "present");
                await host.page.waitForFunction(
                    () => window.__liveSyncLab.dropped().some((message) => message.startsWith("vex-sync:")),
                    undefined,
                    { timeout: 5000 },
                );
                await waitForStorageEntry(guest.page, "attendance-status", statusKey, "present");

                await clickInspectionStatus(host.page);
                await waitForStorageEntry(guest.page, "inspection-status", inspectionKey, "inspected");
                await saveTeamNote(host.page, "Shared team note");
                await guest.page.waitForFunction(
                    () => Object.values(JSON.parse(localStorage.getItem("team-notes") || "{}"))
                        .some((entry) => Boolean(
                            entry
                            && typeof entry === "object"
                            && (entry as { note?: unknown }).note === "Shared team note",
                        )),
                    undefined,
                    { timeout: 10000 },
                );
                assert.deepEqual(await host.page.evaluate(() => window.__liveSyncLab.dropped().length), 1);
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        await runScenario("concurrent hub and guest edits merge without losing either status", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, confidentialPassword);
            try {
                await pair(host.page, guest.page);
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(guest.page);

                const previousSnapshots = await host.page.evaluate(
                    () => window.__liveSyncLab.sent().filter((message) => message.startsWith("vex-sync:")).length,
                );
                await host.page.evaluate(() => window.__liveSyncLab.delayNext("vex-sync:", 500));
                await clickAttendanceStatus(host.page);
                await host.page.waitForFunction(
                    (previous) => window.__liveSyncLab.sent()
                        .filter((message) => message.startsWith("vex-sync:")).length > previous,
                    previousSnapshots,
                    { timeout: 5000 },
                );
                await clickAttendanceStatus(guest.page, "present", "Student Beta");
                await new Promise((resolve) => setTimeout(resolve, 650));

                await waitForStorageEntry(host.page, "attendance-status", statusKey, "present");
                await waitForStorageEntry(host.page, "attendance-status", secondStatusKey, "present");
                await waitForStorageEntry(guest.page, "attendance-status", statusKey, "present");
                await waitForStorageEntry(guest.page, "attendance-status", secondStatusKey, "present");
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        await runScenario("concurrent edits to one status converge by revision and device ID", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, confidentialPassword);
            try {
                await pair(host.page, guest.page);
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(guest.page);

                const [hostDeviceId, guestDeviceId] = await Promise.all([
                    host.page.evaluate(() => localStorage.getItem("attendance-device-id")),
                    guest.page.evaluate(() => localStorage.getItem("attendance-device-id")),
                ]);
                assert.ok(hostDeviceId && guestDeviceId && hostDeviceId !== guestDeviceId);
                const expectedStatus = hostDeviceId > guestDeviceId ? "present" : "absent";
                const previousSnapshotCounts = await Promise.all([
                    host.page.evaluate(
                        () => window.__liveSyncLab.sent()
                            .filter((message) => message.startsWith("vex-sync:")).length,
                    ),
                    guest.page.evaluate(
                        () => window.__liveSyncLab.sent()
                            .filter((message) => message.startsWith("vex-sync:")).length,
                    ),
                ]);
                await Promise.all([
                    host.page.evaluate(() => window.__liveSyncLab.delayNext("vex-sync:", 500)),
                    guest.page.evaluate(() => window.__liveSyncLab.delayNext("vex-sync:", 500)),
                ]);
                await clickAttendanceStatus(host.page, "present");
                await clickAttendanceStatus(guest.page, "absent");
                await Promise.all([
                    host.page.waitForFunction(
                        (previous) => window.__liveSyncLab.sent()
                            .filter((message) => message.startsWith("vex-sync:")).length > previous,
                        previousSnapshotCounts[0],
                        { timeout: 5000 },
                    ),
                    guest.page.waitForFunction(
                        (previous) => window.__liveSyncLab.sent()
                            .filter((message) => message.startsWith("vex-sync:")).length > previous,
                        previousSnapshotCounts[1],
                        { timeout: 5000 },
                    ),
                ]);

                await Promise.all([
                    waitForStorageEntry(host.page, "attendance-status", statusKey, expectedStatus),
                    waitForStorageEntry(guest.page, "attendance-status", statusKey, expectedStatus),
                ]);
                assert.equal((await readStorage(host.page, "attendance-status"))[statusKey], expectedStatus);
                assert.equal((await readStorage(guest.page, "attendance-status"))[statusKey], expectedStatus);
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        await runScenario("permissive guest receives inspection and team notes but no confidential state", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, permissivePassword);
            try {
                await pair(host.page, guest.page, false, true);
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(guest.page);

                await clickAttendanceStatus(host.page);
                await clickInspectionStatus(host.page);
                await waitForStorageEntry(guest.page, "inspection-status", inspectionKey, "inspected");
                await saveTeamNote(host.page, "Permissive team note");
                await guest.page.waitForFunction(
                    () => Object.values(JSON.parse(localStorage.getItem("team-notes") || "{}"))
                        .some((entry) => Boolean(
                            entry
                            && typeof entry === "object"
                            && (entry as { note?: unknown }).note === "Permissive team note",
                        )),
                    undefined,
                    { timeout: 10000 },
                );
                assert.equal((await readStorage(guest.page, "attendance-status"))[statusKey], undefined);
                assert.deepEqual(await readStorage(guest.page, "student-notes"), {});
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        await runScenario("hub accepts a second guest and broadcasts changes to both clients", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const firstGuest = await createPage(lab!, confidentialPassword);
            const secondGuest = await createPage(lab!, confidentialPassword, "host", {
                key: statusKey,
                status: "absent",
            });
            try {
                const firstOffer = await pair(host.page, firstGuest.page);
                await waitForQrChange(host.page, firstOffer);
                await Promise.all([
                    host.page.evaluate(() => document.querySelector<HTMLDialogElement>(
                        "#live-sync-success-dialog",
                    )?.close()),
                    firstGuest.page.evaluate(() => document.querySelector<HTMLDialogElement>(
                        "#live-sync-success-dialog",
                    )?.close()),
                ]);
                await closeSyncDialogs(firstGuest.page);

                const previousChallenges = await host.page.evaluate(
                    () => window.__liveSyncLab.sent()
                        .filter((message) => message.startsWith("vex-auth-challenge:")).length,
                );
                await host.page.evaluate(() =>
                    window.__liveSyncLab.delayNext("vex-auth-challenge:", 1500)
                );
                const secondPair = pair(host.page, secondGuest.page, false, false, true)
                    .then(() => null, (error: unknown) => error);
                try {
                    await host.page.waitForFunction(
                        (previous) => window.__liveSyncLab.sent()
                            .filter((message) => message.startsWith("vex-auth-challenge:")).length > previous,
                        previousChallenges,
                        { timeout: 20000 },
                    );
                } catch (error) {
                    const hostStatus = await host.page.locator("#live-sync-status").textContent();
                    throw new Error(`Second guest did not reach the delayed authentication challenge (${hostStatus}); ${String(error)}`);
                }
                await clickAttendanceStatus(firstGuest.page);
                await waitForStorageEntry(host.page, "attendance-status", statusKey, "present");
                const pairError = await secondPair;
                if (pairError) throw pairError;

                await closeSyncDialogs(host.page);
                await closeSyncDialogs(firstGuest.page);
                await closeSyncDialogs(secondGuest.page);
                try {
                    await host.page.waitForFunction(
                        () => {
                            const dialog = document.querySelector<HTMLDialogElement>("#sync-review-dialog");
                            return Boolean(dialog?.open
                                && dialog.querySelector(".sync-review-person")?.textContent === "Student Alpha");
                        },
                        undefined,
                        { timeout: 10000 },
                    );
                } catch (error) {
                    const diagnostics = await Promise.all([
                        host.page.evaluate(() => ({
                            status: document.querySelector("#live-sync-status")?.textContent,
                            dialog: document.querySelector<HTMLDialogElement>("#sync-review-dialog")?.open,
                            summary: document.querySelector("#sync-review-summary")?.textContent,
                            attendance: localStorage.getItem("attendance-status"),
                            sent: window.__liveSyncLab.sent(),
                        })),
                        secondGuest.page.evaluate(() => ({
                            status: document.querySelector("#live-sync-status")?.textContent,
                            attendance: localStorage.getItem("attendance-status"),
                            sent: window.__liveSyncLab.sent(),
                        })),
                    ]);
                    throw new Error(`The second guest's initial conflict was not reviewed: ${JSON.stringify(diagnostics)}; ${String(error)}`);
                }
                await host.page.locator("#close-sync-review").click();
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(firstGuest.page);
                await closeSyncDialogs(secondGuest.page);

                await waitForStorageEntry(secondGuest.page, "attendance-status", statusKey, "present");
                assert.equal(await host.page.locator("#live-sync-device-count").textContent(), "3");
            } finally {
                await host.context.close();
                await firstGuest.context.close();
                await secondGuest.context.close();
            }
        }, failures, selection);

        await runScenario("invalid confidential proof does not unlock live attendance", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, confidentialPassword);
            try {
                await pair(host.page, guest.page, true);
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(guest.page);
                await clickAttendanceStatus(host.page);
                await new Promise((resolve) => setTimeout(resolve, 500));
                assert.equal((await readStorage(guest.page, "attendance-status"))[statusKey], undefined);
                const modified = await guest.page.evaluate(() => window.__liveSyncLab.modified());
                assert.ok(modified.some((message) => message.startsWith("vex-auth-response:")));
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        await runScenario("missed heartbeat and probe responses close only the guest connection", async () => {
            const host = await createPage(lab!, confidentialPassword);
            const guest = await createPage(lab!, confidentialPassword);
            try {
                await pair(host.page, guest.page);
                await closeSyncDialogs(host.page);
                await closeSyncDialogs(guest.page);
                await guest.page.evaluate(() => {
                    window.__liveSyncLab.dropAll("vex-live:heartbeat");
                    window.__liveSyncLab.dropAll("vex-live:pong");
                });
                await host.page.evaluate(() => window.__liveSyncLab.accelerateClock(100));
                await host.page.waitForFunction(
                    () => document.querySelector("#live-sync-status")?.textContent === "Live sync disconnected",
                    undefined,
                    { timeout: 10000 },
                );
                assert.equal(await host.page.locator("#live-sync-indicator").isHidden(), true);
            } finally {
                await host.context.close();
                await guest.context.close();
            }
        }, failures, selection);

        if (failures.length) {
            throw new Error(`${failures.length} live-sync scenario${failures.length === 1 ? "" : "s"} failed: ${failures.join(", ")}`);
        }
        console.log("All local WebRTC sync scenarios passed.");
    } finally {
        if (lab) await lab.close();
        await fs.promises.rm(temporaryRoot, { recursive: true, force: true });
    }
}

await main();
