const PAGE_PASSWORD = "#galcode";
const AUTH_SESSION_KEY = "galcode-unlocked-2027";

const STORAGE_KEYS = {
    wishes: "galcode-wishes-2027",
    tributes: "galcode-tributes-2027",
    photos: "galcode-photos-2027",
    gallery: "galcode-gallery-2027",
    theme: "galcode-theme-2027",
    lang: "galcode-lang-2027",
    songs: "galcode-songs-2027",
    voiceNotes: "galcode-voice-notes-2027",
};

const CLOUD_STATE_DOC_ID = "galcode-main";
const CLOUD_STATE_COLLECTION = "loveSquareState";
const CLOUD_WISHES_COLLECTION = "galcodeWishes";
const CLOUD_VOICE_COLLECTION = "galcodeVoiceNotes";
const CLOUD_SONGS_COLLECTION = "galcodeSongs";
const CLOUD_GALLERY_COLLECTION = "galcodeGallery";

let lastCloudUploadError = "";
let hasReceivedVoiceSnapshot = false;
let hasReceivedSongsSnapshot = false;
let hasReceivedGallerySnapshot = false;
let hasReceivedWishesSnapshot = false;
const pendingCloudIds = new Set();

// Password Gate
const authForm = document.getElementById("auth-form");
const authPasswordInput = document.getElementById("auth-password-input");
const authErrorEl = document.getElementById("auth-error");
const lockPageBtn = document.getElementById("lock-page-btn");

function setUnlockedState(unlocked) {
    document.body.classList.toggle("locked", !unlocked);
    if (unlocked) {
        sessionStorage.setItem(AUTH_SESSION_KEY, "1");
        if (authErrorEl) authErrorEl.hidden = true;
    } else {
        sessionStorage.removeItem(AUTH_SESSION_KEY);
        if (authPasswordInput) authPasswordInput.value = "";
        setTimeout(() => authPasswordInput?.focus(), 50);
    }
}

setUnlockedState(sessionStorage.getItem(AUTH_SESSION_KEY) === "1");

authForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if ((authPasswordInput?.value || "") === PAGE_PASSWORD) {
        setUnlockedState(true);
    } else if (authErrorEl) {
        authErrorEl.hidden = false;
        authPasswordInput?.select();
    }
});

lockPageBtn?.addEventListener("click", () => setUnlockedState(false));

function getCloud() {
    return window.LoveSquareCloud || null;
}

function isCloudSyncEnabled() {
    const cloud = getCloud();
    return Boolean(cloud && cloud.db && cloud.firestore);
}

async function uploadFileToCloud(slotOrPath, fileOrBlob, resourceType = "auto", fileName = "") {
    lastCloudUploadError = "";
    const cloud = getCloud();
    if (!cloud || typeof cloud.uploadToCloudinary !== "function" || !fileOrBlob) {
        lastCloudUploadError = "Cloud uploader is not ready yet.";
        return null;
    }
    const safeFileName = fileName || (fileOrBlob && fileOrBlob.name) || "";
    try {
        return await cloud.uploadToCloudinary(fileOrBlob, resourceType, safeFileName);
    } catch (err) {
        if (resourceType !== "auto") {
            try {
                return await cloud.uploadToCloudinary(fileOrBlob, "auto", safeFileName);
            } catch (retryErr) {
                lastCloudUploadError = retryErr?.message || "Cloud upload failed.";
                return null;
            }
        }
        lastCloudUploadError = err?.message || "Cloud upload failed.";
        return null;
    }
}

async function syncCloudPatch(patch) {
    if (!isCloudSyncEnabled() || !patch || typeof patch !== "object") return false;
    const cloud = getCloud();
    try {
        const stateRef = cloud.firestore.doc(cloud.db, CLOUD_STATE_COLLECTION, CLOUD_STATE_DOC_ID);
        await cloud.firestore.setDoc(
            stateRef,
            { ...patch, updatedAt: Date.now() },
            { merge: true }
        );
        return true;
    } catch (err) {
        console.warn("Firestore sync error:", err);
        return false;
    }
}

async function upsertDoc(colName, docId, data) {
    if (!isCloudSyncEnabled() || !docId) return false;
    const cloud = getCloud();
    try {
        await cloud.firestore.setDoc(
            cloud.firestore.doc(cloud.db, colName, String(docId)),
            data,
            { merge: true }
        );
        return true;
    } catch (err) {
        console.warn(`Firestore upsert error (${colName}):`, err);
        return false;
    }
}

async function removeDoc(colName, docId) {
    if (!isCloudSyncEnabled() || !docId) return false;
    const cloud = getCloud();
    try {
        await cloud.firestore.deleteDoc(
            cloud.firestore.doc(cloud.db, colName, String(docId))
        );
        return true;
    } catch (err) {
        console.warn(`Firestore delete error (${colName}):`, err);
        return false;
    }
}

async function clearCollectionDocs(colName) {
    if (!isCloudSyncEnabled()) return;
    const cloud = getCloud();
    try {
        const snap = await cloud.firestore.getDocs(
            cloud.firestore.collection(cloud.db, colName)
        );
        await Promise.all(
            snap.docs.map((d) => cloud.firestore.deleteDoc(d.ref))
        );
    } catch (err) {
        console.warn(`Firestore clear error (${colName}):`, err);
    }
}

// IndexedDB for local fallback
const DB_NAME = "galcode-media-db-2027";
const DB_VERSION = 1;
const MEDIA_STORE = "media";

function openMediaDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(MEDIA_STORE)) {
                db.createObjectStore(MEDIA_STORE);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function saveMediaBlob(key, blob) {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readwrite");
            tx.objectStore(MEDIA_STORE).put(blob, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) { return false; }
}

async function getMediaBlob(key) {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readonly");
            const req = tx.objectStore(MEDIA_STORE).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (err) { return null; }
}

async function deleteMediaBlob(key) {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readwrite");
            tx.objectStore(MEDIA_STORE).delete(key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) { return false; }
}

async function clearAllMediaBlobs() {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readwrite");
            tx.objectStore(MEDIA_STORE).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) { return false; }
}

function safeSetLocalStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) {}
}

function pauseContainerAudios(containerEl, exceptEl = null) {
    if (!containerEl) return;
    containerEl.querySelectorAll("audio").forEach((el) => {
        if (el !== exceptEl && !el.paused) el.pause();
    });
}

// Themes, Language & Countdown
const themeButtons = document.querySelectorAll(".theme-btn");
const langToggleBtn = document.getElementById("lang-toggle-btn");
const resetDefaultsBtn = document.getElementById("reset-defaults-btn");
const milestoneBanner = document.getElementById("milestone-banner");
const countdownHeading = document.getElementById("countdown-heading");
let lastTargetYear = null;

function toArabicDigits(num) {
    return String(num).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
}

function setTextIfExists(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

function updateCountdown() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const targetYear = currentYear + 1;
    const target = new Date(targetYear, 0, 1, 0, 0, 0);
    const diffMs = Math.max(0, target - now);

    const totalSeconds = Math.floor(diffMs / 1000);
    const totalDays = Math.floor(totalSeconds / 86400);
    const months = Math.floor(totalDays / 30);
    const remDays = totalDays % 30;
    const weeks = Math.floor(remDays / 7);
    const days = remDays % 7;

    const lang = localStorage.getItem(STORAGE_KEYS.lang) || "en";
    if (countdownHeading) {
        countdownHeading.textContent = lang === "ar"
            ? `العد التنازلي لعام ${toArabicDigits(targetYear)}`
            : `Countdown to ${targetYear}`;
    }

    setTextIfExists("cd-months", lang === "ar" ? toArabicDigits(months) : months);
    setTextIfExists("cd-weeks", lang === "ar" ? toArabicDigits(weeks) : weeks);
    setTextIfExists("cd-days", lang === "ar" ? toArabicDigits(days) : days);
    setTextIfExists("cd-hours", String(Math.floor((totalSeconds % 86400) / 3600)).padStart(2, "0"));
    setTextIfExists("cd-minutes", String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0"));
    setTextIfExists("cd-seconds", String(totalSeconds % 60).padStart(2, "0"));

    if (lastTargetYear !== null && targetYear !== lastTargetYear) {
        if (milestoneBanner) {
            milestoneBanner.hidden = false;
            milestoneBanner.textContent = `Alhamdulillah—Welcome to ${currentYear}! Create your own happiness — Gal code. Ameen.`;
        }
        if (typeof spawnConfettiBurst === "function") spawnConfettiBurst();
    }
    lastTargetYear = targetYear;
}

function applyTheme(themeName, syncCloud = false) {
    const validTheme = ["plum", "terracotta", "teal"].includes(themeName) ? themeName : "plum";
    document.body.setAttribute("data-theme", validTheme);
    themeButtons.forEach((btn) => btn.classList.toggle("active", btn.getAttribute("data-theme") === validTheme));
    localStorage.setItem(STORAGE_KEYS.theme, validTheme);
    if (syncCloud) syncCloudPatch({ theme: validTheme });
}

themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.getAttribute("data-theme"), true));
});

const BILINGUAL_TEXT = {
    en: {
        heroTitle: "#Gal code 💋",
        heroSubtitleHtml: "Create your own happiness",
        audioHeading: "Special Audio Messages",
        audioDesc: "Include your name, then upload or record a voice note.",
        galleryHeading: "Our 2026 Memories",
        wishesHeading: "2026 Gratitude & New Year Wishes Wall",
        wishesDesc: "Leave a short reflection on what you are grateful to Allah for in 2026 or a wish for the New Year.",
        duaHeading: "Closing Du'a",
        duaText: "O Allah, thank you for carrying us through 2026. Grant Gal code — Aminah, Mariam, Faridah, Sophia, and Firdaus — steadfast faith, good health, strong sisterhood, and success in this life and the Hereafter. Ameen.",
    },
    ar: {
        heroTitle: "#Gal code 💋",
        heroSubtitleHtml: "اصنع سعادتك بنفسك — Create your own happiness",
        audioHeading: "رسائل صوتية خاصة",
        audioDesc: "اكتب اسمك ثم ارفع أو سجّل رسالة صوتية.",
        galleryHeading: "ذكرياتنا في ٢٠٢٦",
        wishesHeading: "حائط الشكر على ٢٠٢٦ وأمنيات العام الجديد",
        wishesDesc: "شارك كلمة امتنان لله على ما منّ به في ٢٠٢٦ أو دعاءً للعام الجديد.",
        duaHeading: "الدعاء الختامي",
        duaText: "اللهم لك الحمد على ما يسّرت لنا في عام ٢٠٢٦، وبارك لـ Gal code — أمينة، مريم، فريدة، صوفيا، وفردوس — وارزقهن الثبات والعافية والأخوة الصادقة. آمين.",
    },
};

function applyLanguage(lang, syncCloud = false) {
    const mode = lang === "ar" ? "ar" : "en";
    const t = BILINGUAL_TEXT[mode];
    document.documentElement.lang = mode;
    document.documentElement.dir = mode === "ar" ? "rtl" : "ltr";

    const setElText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    const setElHtml = (id, val) => { const el = document.getElementById(id); if (el) el.innerHTML = val; };

    setElText("hero-title", t.heroTitle);
    setElHtml("hero-subtitle", t.heroSubtitleHtml);
    setElText("audio-heading", t.audioHeading);
    setElText("audio-desc", t.audioDesc);
    setElText("gallery-heading", t.galleryHeading);
    setElText("wishes-heading", t.wishesHeading);
    setElText("wishes-desc", t.wishesDesc);
    setElText("dua-heading", t.duaHeading);
    setElText("dua-text", t.duaText);

    document.querySelectorAll(".countdown-label").forEach((label) => {
        const val = label.getAttribute(mode === "ar" ? "data-ar" : "data-en");
        if (val) label.textContent = val;
    });
    if (langToggleBtn) langToggleBtn.textContent = mode === "ar" ? "English / عربي" : "عربي / English";
    localStorage.setItem(STORAGE_KEYS.lang, mode);
    updateCountdown();
    if (syncCloud) syncCloudPatch({ lang: mode });
}

langToggleBtn?.addEventListener("click", () => {
    const current = localStorage.getItem(STORAGE_KEYS.lang) || "en";
    applyLanguage(current === "en" ? "ar" : "en", true);
});

resetDefaultsBtn?.addEventListener("click", async () => {
    if (!confirm("Reset saved tributes, uploaded photos, gallery, audios, songs, and notes for everyone?")) return;
    Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
    await clearAllMediaBlobs();
    await Promise.all([
        clearCollectionDocs(CLOUD_VOICE_COLLECTION),
        clearCollectionDocs(CLOUD_SONGS_COLLECTION),
        clearCollectionDocs(CLOUD_GALLERY_COLLECTION),
        clearCollectionDocs(CLOUD_WISHES_COLLECTION),
        syncCloudPatch({
            theme: "plum",
            lang: "en",
            tributes: {},
            couplePhotos: { "img-couple-1": [] },
        }),
    ]);
    window.location.reload();
});

applyTheme(localStorage.getItem(STORAGE_KEYS.theme) || "plum");
applyLanguage(localStorage.getItem(STORAGE_KEYS.lang) || "en");

// 1. Tribute & Single Group Photo
const tribute1 = document.getElementById("tribute-1");
let savedTributes = JSON.parse(localStorage.getItem(STORAGE_KEYS.tributes)) || {};
if (savedTributes.tribute1 && tribute1) tribute1.textContent = savedTributes.tribute1;

if (tribute1) {
    tribute1.addEventListener("input", () => {
        savedTributes.tribute1 = tribute1.textContent.trim();
        safeSetLocalStorage(STORAGE_KEYS.tributes, savedTributes);
    });
    tribute1.addEventListener("blur", () => {
        savedTributes.tribute1 = tribute1.textContent.trim();
        safeSetLocalStorage(STORAGE_KEYS.tributes, savedTributes);
        syncCloudPatch({ tributes: savedTributes });
    });
}

let savedCouplePhotos = JSON.parse(localStorage.getItem(STORAGE_KEYS.photos)) || { "img-couple-1": [] };
const COUPLE_DELETE_BUTTON_MAP = { "img-couple-1": "delete-couple-1-btn" };

function syncCoupleDeleteButtonState(imgId) {
    const btn = document.getElementById(COUPLE_DELETE_BUTTON_MAP[imgId]);
    if (!btn) return;
    const list = Array.isArray(savedCouplePhotos[imgId]) ? savedCouplePhotos[imgId] : [];
    btn.disabled = list.length === 0;
}

function appendCoupleExtraPhoto(imgId, entry) {
    const originalImg = document.getElementById(imgId);
    const frame = originalImg ? originalImg.parentElement : null;
    if (!frame || !entry || !entry.src) return;
    if (frame.querySelector(`img[data-couple-upload-id="${entry.id}"]`)) return;

    const extraImg = document.createElement("img");
    extraImg.src = entry.src;
    extraImg.alt = entry.alt || "Uploaded Photo";
    extraImg.dataset.coupleUploadId = entry.id;
    extraImg.dataset.isUploadedCouple = "true";
    frame.appendChild(extraImg);
    syncCoupleDeleteButtonState(imgId);
}

async function deleteCoupleUploadedPhoto(imgId, uploadId) {
    const list = Array.isArray(savedCouplePhotos[imgId]) ? savedCouplePhotos[imgId] : [];
    const target = uploadId ? list.find((item) => item.id === uploadId) : list[list.length - 1];
    if (!target) return;

    savedCouplePhotos[imgId] = list.filter((item) => item.id !== target.id);
    safeSetLocalStorage(STORAGE_KEYS.photos, savedCouplePhotos);

    document.getElementById(imgId)?.parentElement
        ?.querySelector(`img[data-couple-upload-id="${target.id}"]`)?.remove();

    if (target.dbKey) await deleteMediaBlob(target.dbKey);
    syncCoupleDeleteButtonState(imgId);
    await syncCloudPatch({ couplePhotos: savedCouplePhotos });
}

document.getElementById(COUPLE_DELETE_BUTTON_MAP["img-couple-1"])?.addEventListener("click", async () => {
    if ((savedCouplePhotos["img-couple-1"] || []).length === 0) return;
    if (!confirm("Delete the most recently uploaded photo for this card?")) return;
    await deleteCoupleUploadedPhoto("img-couple-1");
});
syncCoupleDeleteButtonState("img-couple-1");

async function previewImage(event, imgId) {
    const file = event.target.files[0];
    if (!file) return;

    const uploadId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const dbKey = `couple-${imgId}-${uploadId}`;
    await saveMediaBlob(dbKey, file);

    const cloudUrl = await uploadFileToCloud(`couple-${imgId}`, file, "image", file.name);
    const displaySrc = cloudUrl || URL.createObjectURL(file);

    const entry = {
        id: uploadId,
        dbKey,
        src: cloudUrl || null,
        alt: file.name.replace(/\.[^.]+$/, "") || "Uploaded Photo",
    };

    if (!Array.isArray(savedCouplePhotos[imgId])) savedCouplePhotos[imgId] = [];
    savedCouplePhotos[imgId].push(entry);
    safeSetLocalStorage(STORAGE_KEYS.photos, savedCouplePhotos);
    appendCoupleExtraPhoto(imgId, { ...entry, src: displaySrc });

    if (cloudUrl) await syncCloudPatch({ couplePhotos: savedCouplePhotos });
    event.target.value = "";
}
window.previewImage = previewImage;

// 2. Live Voice Notes
const audioUpload = document.getElementById("audio-upload");
const audioPlayer = document.getElementById("audio-player");
const downloadAudioBtn = document.getElementById("download-audio-btn");
const speedToggleBtn = document.getElementById("speed-toggle-btn");
const resetAudioBtn = document.getElementById("reset-audio-btn");
const audioDescEl = document.getElementById("audio-desc");
const voiceSpeakerInput = document.getElementById("voice-speaker-input");
const voiceNotesList = document.getElementById("voice-notes-list");
const recordBtn = document.getElementById("record-btn");
const recordTimerEl = document.getElementById("record-timer");

let savedVoiceNotes = JSON.parse(localStorage.getItem(STORAGE_KEYS.voiceNotes)) || [];
let isFastSpeed = false;
let mediaRecorder;
let audioChunks = [];
let recordSeconds = 0;
let recordInterval = null;

function setAudioStatus(message) {
    if (!audioDescEl) return;
    if (message) audioDescEl.textContent = message;
    else {
        const mode = localStorage.getItem(STORAGE_KEYS.lang) === "ar" ? "ar" : "en";
        audioDescEl.textContent = BILINGUAL_TEXT[mode].audioDesc;
    }
}

function saveVoiceNotesLocal() {
    safeSetLocalStorage(STORAGE_KEYS.voiceNotes, savedVoiceNotes);
}

async function renderVoiceNotes() {
    if (!voiceNotesList) return;
    voiceNotesList.innerHTML = "";

    for (const item of savedVoiceNotes) {
        let src = item.url || "";
        if (!src && item.dbKey) {
            const blob = await getMediaBlob(item.dbKey);
            if (blob) src = URL.createObjectURL(blob);
        }
        if (!src) continue;

        const card = document.createElement("div");
        card.className = "voice-note-card";

        const header = document.createElement("div");
        header.className = "voice-note-header";
        const author = document.createElement("strong");
        author.textContent = item.speaker || "Gal code Member";
        const badge = document.createElement("span");
        badge.className = "voice-note-music";
        badge.textContent = "Voice Note";
        header.appendChild(author);
        header.appendChild(badge);

        const player = document.createElement("audio");
        player.controls = true;
        player.preload = "metadata";
        player.src = src;
        player.playbackRate = isFastSpeed ? 1.25 : 1.0;
        player.addEventListener("play", () => {
            pauseContainerAudios(voiceNotesList, player);
            pauseContainerAudios(songsListEl);
            if (audioPlayer && !audioPlayer.paused) audioPlayer.pause();
        });

        const actions = document.createElement("div");
        actions.className = "voice-note-actions";

        const dlBtn = document.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "btn-outline";
        dlBtn.textContent = "Download";
        dlBtn.addEventListener("click", () => {
            const a = document.createElement("a");
            a.href = src;
            a.download = item.fileName || "voice-note.mp3";
            a.target = "_blank";
            a.click();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-outline btn-danger-outline";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async () => {
            if (!confirm(`Delete voice note from ${item.speaker || "this member"} for everyone?`)) return;
            savedVoiceNotes = savedVoiceNotes.filter((v) => v.id !== item.id);
            saveVoiceNotesLocal();
            if (item.dbKey) await deleteMediaBlob(item.dbKey);
            await renderVoiceNotes();
            await removeDoc(CLOUD_VOICE_COLLECTION, item.id);
        });

        actions.appendChild(dlBtn);
        actions.appendChild(delBtn);
        card.appendChild(header);
        card.appendChild(player);
        card.appendChild(actions);
        voiceNotesList.appendChild(card);
    }
}

speedToggleBtn?.addEventListener("click", () => {
    isFastSpeed = !isFastSpeed;
    if (audioPlayer) audioPlayer.playbackRate = isFastSpeed ? 1.25 : 1.0;
    voiceNotesList?.querySelectorAll("audio").forEach((el) => { el.playbackRate = isFastSpeed ? 1.25 : 1.0; });
    speedToggleBtn.textContent = isFastSpeed ? "Speed: 1.25x" : "Speed: 1x";
});

async function addVoiceNoteEntry(fileOrBlob, fileName, speaker) {
    const id = `vn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const dbKey = `voice-${id}`;
    const cleanSpeaker = (speaker || "").trim() || "Gal code Member";

    pendingCloudIds.add(id);
    await saveMediaBlob(dbKey, fileOrBlob);
    const localUrl = URL.createObjectURL(fileOrBlob);
    if (audioPlayer) {
        audioPlayer.src = localUrl;
        audioPlayer.playbackRate = isFastSpeed ? 1.25 : 1.0;
    }

    setAudioStatus(`Uploading ${cleanSpeaker}'s voice note...`);
    const cloudUrl = await uploadFileToCloud(`voice-${id}`, fileOrBlob, "auto", fileName);
    const finalName = cloudUrl && /\.mp3$/i.test(cloudUrl)
        ? fileName.replace(/\.(webm|ogg)$/i, ".mp3")
        : fileName;

    const entry = {
        id,
        dbKey,
        speaker: cleanSpeaker,
        fileName: finalName,
        url: cloudUrl || "",
        createdAt: Date.now(),
    };

    savedVoiceNotes = [entry, ...savedVoiceNotes.filter((v) => v.id !== id)];
    saveVoiceNotesLocal();
    await renderVoiceNotes();

    if (cloudUrl) {
        const ok = await upsertDoc(CLOUD_VOICE_COLLECTION, id, {
            id,
            speaker: cleanSpeaker,
            fileName: finalName,
            url: cloudUrl,
            createdAt: entry.createdAt,
        });
        pendingCloudIds.delete(id);
        setAudioStatus(ok ? "Voice note live for everyone!" : "Uploaded, retry sync.");
        setTimeout(() => setAudioStatus(""), 3000);
    } else {
        pendingCloudIds.delete(id);
        setAudioStatus("");
        alert(`Saved locally, cloud upload failed: ${lastCloudUploadError || "Check connection."}`);
    }
}

audioUpload?.addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    await addVoiceNoteEntry(file, file.name || "voice-note.mp3", voiceSpeakerInput?.value || "");
    event.target.value = "";
});

downloadAudioBtn?.addEventListener("click", () => {
    const latest = savedVoiceNotes[0];
    const src = audioPlayer?.src || latest?.url;
    if (!src) return alert("Record or upload a voice note first.");
    const a = document.createElement("a");
    a.href = src;
    a.download = latest?.fileName || "voice-greeting.mp3";
    a.target = "_blank";
    a.click();
});

function getSupportedAudioMimeType() {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
    return ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]
        .find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

function formatTimer(sec) {
    return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

function stopRecordTimer() {
    if (recordInterval) { clearInterval(recordInterval); recordInterval = null; }
}

resetAudioBtn?.addEventListener("click", async () => {
    if (savedVoiceNotes.length === 0) return;
    if (!confirm("Delete ALL voice notes for everyone?")) return;
    for (const v of savedVoiceNotes) { if (v.dbKey) await deleteMediaBlob(v.dbKey); }
    savedVoiceNotes = [];
    saveVoiceNotesLocal();
    await renderVoiceNotes();
    await clearCollectionDocs(CLOUD_VOICE_COLLECTION);
});

recordBtn?.addEventListener("click", async () => {
    if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
        stopRecordTimer();
        recordBtn.textContent = "Start Recording";
        return;
    }
    try {
        pauseContainerAudios(songsListEl);
        pauseContainerAudios(voiceNotesList);
        if (audioPlayer && !audioPlayer.paused) audioPlayer.pause();

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mime = getSupportedAudioMimeType();
        mediaRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        audioChunks = [];

        mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) audioChunks.push(e.data); };
        mediaRecorder.onstop = async () => {
            stream.getTracks().forEach((track) => track.stop());
            stopRecordTimer();
            if (audioChunks.length === 0) return;

            const rawType = mediaRecorder.mimeType || audioChunks[0].type || "audio/webm";
            const cleanType = rawType.split(";")[0];
            const ext = cleanType.includes("mp4") || cleanType.includes("m4a") ? "m4a"
                : cleanType.includes("ogg") ? "ogg" : "webm";

            const speaker = voiceSpeakerInput?.value || "";
            const slug = (speaker || "galcode").toLowerCase().replace(/[^a-z0-9]+/g, "-");
            const fileName = `voice-${slug}-${Date.now()}.${ext}`;
            const blob = new Blob(audioChunks, { type: cleanType });
            await addVoiceNoteEntry(new File([blob], fileName, { type: cleanType }), fileName, speaker);
        };

        mediaRecorder.start();
        recordSeconds = 0;
        if (recordTimerEl) recordTimerEl.textContent = "00:00";
        recordBtn.textContent = "Stop Recording";
        recordInterval = setInterval(() => {
            recordSeconds += 1;
            if (recordTimerEl) recordTimerEl.textContent = formatTimer(recordSeconds);
        }, 1000);
    } catch (err) {
        stopRecordTimer();
        recordBtn.textContent = "Start Recording";
        alert("Microphone access is required to record an audio message.");
    }
});

renderVoiceNotes();

// 3. Live Shared Songs
const songUploaderInput = document.getElementById("song-uploader-input");
const songUploadInput = document.getElementById("song-upload-input");
const songsListEl = document.getElementById("songs-list");
let savedSongs = JSON.parse(localStorage.getItem(STORAGE_KEYS.songs)) || [];

function saveSongsLocal() { safeSetLocalStorage(STORAGE_KEYS.songs, savedSongs); }

async function renderSongsList() {
    if (!songsListEl) return;
    songsListEl.innerHTML = "";

    for (const song of savedSongs) {
        let src = song.url || "";
        if (!src && song.dbKey) {
            const blob = await getMediaBlob(song.dbKey);
            if (blob) src = URL.createObjectURL(blob);
        }
        if (!src) continue;

        const row = document.createElement("div");
        row.className = "voice-note-card";

        const meta = document.createElement("div");
        meta.className = "voice-note-header";
        const titleEl = document.createElement("strong");
        titleEl.textContent = song.title || "Shared Song";
        const uploaderEl = document.createElement("span");
        uploaderEl.className = "voice-note-music";
        uploaderEl.textContent = `by ${song.uploader || "Gal code Member"}`;
        meta.appendChild(titleEl);
        meta.appendChild(uploaderEl);

        const player = document.createElement("audio");
        player.controls = true;
        player.preload = "metadata";
        player.src = src;
        player.addEventListener("play", () => {
            pauseContainerAudios(songsListEl, player);
            pauseContainerAudios(voiceNotesList);
            if (audioPlayer && !audioPlayer.paused) audioPlayer.pause();
        });

        const actions = document.createElement("div");
        actions.className = "voice-note-actions";
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-outline btn-danger-outline";
        delBtn.textContent = "Remove";
        delBtn.addEventListener("click", async () => {
            if (!confirm(`Remove "${song.title}" for everyone?`)) return;
            savedSongs = savedSongs.filter((x) => x.id !== song.id);
            saveSongsLocal();
            if (song.dbKey) await deleteMediaBlob(song.dbKey);
            await renderSongsList();
            await removeDoc(CLOUD_SONGS_COLLECTION, song.id);
        });

        actions.appendChild(delBtn);
        row.appendChild(meta);
        row.appendChild(player);
        row.appendChild(actions);
        songsListEl.appendChild(row);
    }
}

songUploadInput?.addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;

    const id = `song-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const dbKey = `media-${id}`;
    const uploader = (songUploaderInput?.value || "").trim() || "Gal code Member";
    const title = file.name.replace(/\.[^.]+$/, "") || "Shared Song";

    pendingCloudIds.add(id);
    await saveMediaBlob(dbKey, file);
    const cloudUrl = await uploadFileToCloud(id, file, "auto", file.name);

    const entry = { id, dbKey, uploader, title, fileName: file.name, url: cloudUrl || "", createdAt: Date.now() };
    savedSongs = [entry, ...savedSongs.filter((s) => s.id !== id)];
    saveSongsLocal();
    await renderSongsList();

    if (cloudUrl) {
        await upsertDoc(CLOUD_SONGS_COLLECTION, id, {
            id, uploader, title, fileName: file.name, url: cloudUrl, createdAt: entry.createdAt,
        });
    } else {
        alert(`Saved locally, cloud upload failed: ${lastCloudUploadError || "Check connection."}`);
    }
    pendingCloudIds.delete(id);
    event.target.value = "";
});

const PAGE_PASSWORD = "#galcode";
const AUTH_SESSION_KEY = "galcode-unlocked-2027";

const STORAGE_KEYS = {
    wishes: "galcode-wishes-2027",
    tributes: "galcode-tributes-2027",
    photos: "galcode-photos-2027",
    gallery: "galcode-gallery-2027",
    theme: "galcode-theme-2027",
    lang: "galcode-lang-2027",
    songs: "galcode-songs-2027",
    voiceNotes: "galcode-voice-notes-2027",
};

const CLOUD_STATE_DOC_ID = "galcode-main";
const CLOUD_STATE_COLLECTION = "loveSquareState";
const CLOUD_WISHES_COLLECTION = "galcodeWishes";
const CLOUD_VOICE_COLLECTION = "galcodeVoiceNotes";
const CLOUD_SONGS_COLLECTION = "galcodeSongs";
const CLOUD_GALLERY_COLLECTION = "galcodeGallery";

let lastCloudUploadError = "";
const pendingCloudIds = new Set();

// Password Gate
const authForm = document.getElementById("auth-form");
const authPasswordInput = document.getElementById("auth-password-input");
const authErrorEl = document.getElementById("auth-error");
const lockPageBtn = document.getElementById("lock-page-btn");

function setUnlockedState(unlocked) {
    document.body.classList.toggle("locked", !unlocked);
    if (unlocked) {
        sessionStorage.setItem(AUTH_SESSION_KEY, "1");
        if (authErrorEl) authErrorEl.hidden = true;
    } else {
        sessionStorage.removeItem(AUTH_SESSION_KEY);
        if (authPasswordInput) authPasswordInput.value = "";
        setTimeout(() => authPasswordInput?.focus(), 50);
    }
}

setUnlockedState(sessionStorage.getItem(AUTH_SESSION_KEY) === "1");

authForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    if ((authPasswordInput?.value || "") === PAGE_PASSWORD) {
        setUnlockedState(true);
    } else if (authErrorEl) {
        authErrorEl.hidden = false;
        authPasswordInput?.select();
    }
});

lockPageBtn?.addEventListener("click", () => setUnlockedState(false));

function getCloud() {
    return window.LoveSquareCloud || null;
}

function isCloudSyncEnabled() {
    const cloud = getCloud();
    return Boolean(cloud && cloud.db && cloud.firestore);
}

async function uploadFileToCloud(slotOrPath, fileOrBlob, resourceType = "auto", fileName = "") {
    lastCloudUploadError = "";
    const cloud = getCloud();
    if (!cloud || typeof cloud.uploadToCloudinary !== "function" || !fileOrBlob) {
        lastCloudUploadError = "Cloud uploader is not ready yet.";
        return null;
    }
    const safeFileName = fileName || (fileOrBlob && fileOrBlob.name) || "";
    try {
        return await cloud.uploadToCloudinary(fileOrBlob, resourceType, safeFileName);
    } catch (err) {
        if (resourceType !== "auto") {
            try {
                return await cloud.uploadToCloudinary(fileOrBlob, "auto", safeFileName);
            } catch (retryErr) {
                lastCloudUploadError = retryErr?.message || "Cloud upload failed.";
                return null;
            }
        }
        lastCloudUploadError = err?.message || "Cloud upload failed.";
        return null;
    }
}

async function syncCloudPatch(patch) {
    if (!isCloudSyncEnabled() || !patch || typeof patch !== "object") return false;
    const cloud = getCloud();
    try {
        const stateRef = cloud.firestore.doc(cloud.db, CLOUD_STATE_COLLECTION, CLOUD_STATE_DOC_ID);
        await cloud.firestore.setDoc(
            stateRef,
            { ...patch, updatedAt: Date.now() },
            { merge: true }
        );
        return true;
    } catch (err) {
        console.warn("Firestore sync error:", err);
        return false;
    }
}

async function upsertDoc(colName, docId, data) {
    if (!isCloudSyncEnabled() || !docId) return false;
    const cloud = getCloud();
    try {
        await cloud.firestore.setDoc(
            cloud.firestore.doc(cloud.db, colName, String(docId)),
            data,
            { merge: true }
        );
        return true;
    } catch (err) {
        console.warn(`Firestore upsert error (${colName}):`, err);
        return false;
    }
}

async function removeDoc(colName, docId) {
    if (!isCloudSyncEnabled() || !docId) return false;
    const cloud = getCloud();
    try {
        await cloud.firestore.deleteDoc(
            cloud.firestore.doc(cloud.db, colName, String(docId))
        );
        return true;
    } catch (err) {
        console.warn(`Firestore delete error (${colName}):`, err);
        return false;
    }
}

async function clearCollectionDocs(colName) {
    if (!isCloudSyncEnabled()) return;
    const cloud = getCloud();
    try {
        const snap = await cloud.firestore.getDocs(
            cloud.firestore.collection(cloud.db, colName)
        );
        await Promise.all(
            snap.docs.map((d) => cloud.firestore.deleteDoc(d.ref))
        );
    } catch (err) {
        console.warn(`Firestore clear error (${colName}):`, err);
    }
}

// IndexedDB for local fallback
const DB_NAME = "galcode-media-db-2027";
const DB_VERSION = 1;
const MEDIA_STORE = "media";

function openMediaDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(MEDIA_STORE)) {
                db.createObjectStore(MEDIA_STORE);
            }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function saveMediaBlob(key, blob) {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readwrite");
            tx.objectStore(MEDIA_STORE).put(blob, key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) { return false; }
}

async function getMediaBlob(key) {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readonly");
            const req = tx.objectStore(MEDIA_STORE).get(key);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => reject(req.error);
        });
    } catch (err) { return null; }
}

async function deleteMediaBlob(key) {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readwrite");
            tx.objectStore(MEDIA_STORE).delete(key);
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) { return false; }
}

async function clearAllMediaBlobs() {
    try {
        const db = await openMediaDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(MEDIA_STORE, "readwrite");
            tx.objectStore(MEDIA_STORE).clear();
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => reject(tx.error);
        });
    } catch (err) { return false; }
}

function safeSetLocalStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) {}
}

function pauseContainerAudios(containerEl, exceptEl = null) {
    if (!containerEl) return;
    containerEl.querySelectorAll("audio").forEach((el) => {
        if (el !== exceptEl && !el.paused) el.pause();
    });
}

// Merge helper so pending/in-flight items are never wiped by a snapshot
function mergeSnapshotItems(remoteItems, localItems, getKey, pendingKeyFn, sortFn) {
    const byKey = new Map();
    const localByKey = new Map();

    for (const local of localItems) {
        const key = getKey(local);
        if (!key) continue;
        localByKey.set(key, local);
        if (pendingCloudIds.has(pendingKeyFn(local, key))) {
            byKey.set(key, local);
        }
    }

    for (const remote of remoteItems) {
        const key = getKey(remote);
        if (!key) continue;
        const pKey = pendingKeyFn(remote, key);
        const existingLocal = localByKey.get(key);
        const mergedItem = {
            ...remote,
            dbKey: existingLocal?.dbKey || remote.dbKey || null,
        };
        if (pendingCloudIds.has(pKey) && !remote.url && !remote.src && existingLocal) {
            byKey.set(key, existingLocal);
        } else {
            byKey.set(key, mergedItem);
            pendingCloudIds.delete(pKey);
        }
    }

    return Array.from(byKey.values()).sort(sortFn);
}

// Themes, Language & Countdown
const themeButtons = document.querySelectorAll(".theme-btn");
const langToggleBtn = document.getElementById("lang-toggle-btn");
const resetDefaultsBtn = document.getElementById("reset-defaults-btn");
const milestoneBanner = document.getElementById("milestone-banner");
const countdownHeading = document.getElementById("countdown-heading");
let lastTargetYear = null;

function toArabicDigits(num) {
    return String(num).replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
}

function setTextIfExists(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
}

function updateCountdown() {
    const now = new Date();
    const currentYear = now.getFullYear();
    const targetYear = currentYear + 1;
    const target = new Date(targetYear, 0, 1, 0, 0, 0);
    const diffMs = Math.max(0, target - now);

    const totalSeconds = Math.floor(diffMs / 1000);
    const totalDays = Math.floor(totalSeconds / 86400);
    const months = Math.floor(totalDays / 30);
    const remDays = totalDays % 30;
    const weeks = Math.floor(remDays / 7);
    const days = remDays % 7;

    const lang = localStorage.getItem(STORAGE_KEYS.lang) || "en";
    if (countdownHeading) {
        countdownHeading.textContent = lang === "ar"
            ? `العد التنازلي لعام ${toArabicDigits(targetYear)}`
            : `Countdown to ${targetYear}`;
    }

    setTextIfExists("cd-months", lang === "ar" ? toArabicDigits(months) : months);
    setTextIfExists("cd-weeks", lang === "ar" ? toArabicDigits(weeks) : weeks);
    setTextIfExists("cd-days", lang === "ar" ? toArabicDigits(days) : days);
    setTextIfExists("cd-hours", String(Math.floor((totalSeconds % 86400) / 3600)).padStart(2, "0"));
    setTextIfExists("cd-minutes", String(Math.floor((totalSeconds % 3600) / 60)).padStart(2, "0"));
    setTextIfExists("cd-seconds", String(totalSeconds % 60).padStart(2, "0"));

    if (lastTargetYear !== null && targetYear !== lastTargetYear) {
        if (milestoneBanner) {
            milestoneBanner.hidden = false;
            milestoneBanner.textContent = `Alhamdulillah—Welcome to ${currentYear}! Create your own happiness — Gal code. Ameen.`;
        }
        if (typeof spawnConfettiBurst === "function") spawnConfettiBurst();
    }
    lastTargetYear = targetYear;
}

function applyTheme(themeName, syncCloud = false) {
    const validTheme = ["plum", "terracotta", "teal"].includes(themeName) ? themeName : "plum";
    document.body.setAttribute("data-theme", validTheme);
    themeButtons.forEach((btn) => btn.classList.toggle("active", btn.getAttribute("data-theme") === validTheme));
    localStorage.setItem(STORAGE_KEYS.theme, validTheme);
    if (syncCloud) syncCloudPatch({ theme: validTheme });
}

themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.getAttribute("data-theme"), true));
});

const BILINGUAL_TEXT = {
    en: {
        heroTitle: "#Gal code 💋",
        heroSubtitleHtml: "Create your own happiness",
        audioHeading: "Special Audio Messages",
        audioDesc: "Include your name, then upload or record a voice note.",
        galleryHeading: "Our 2026 Memories",
        wishesHeading: "2026 Gratitude & New Year Wishes Wall",
        wishesDesc: "Leave a short reflection on what you are grateful to Allah for in 2026 or a wish for the New Year.",
        duaHeading: "Closing Du'a",
        duaText: "O Allah, thank you for carrying us through 2026. Grant Gal code — Aminah, Mariam, Faridah, Sophia, and Firdaus — steadfast faith, good health, strong sisterhood, and success in this life and the Hereafter. Ameen.",
    },
    ar: {
        heroTitle: "#Gal code 💋",
        heroSubtitleHtml: "اصنع سعادتك بنفسك — Create your own happiness",
        audioHeading: "رسائل صوتية خاصة",
        audioDesc: "اكتب اسمك ثم ارفع أو سجّل رسالة صوتية.",
        galleryHeading: "ذكرياتنا في ٢٠٢٦",
        wishesHeading: "حائط الشكر على ٢٠٢٦ وأمنيات العام الجديد",
        wishesDesc: "شارك كلمة امتنان لله على ما منّ به في ٢٠٢٦ أو دعاءً للعام الجديد.",
        duaHeading: "الدعاء الختامي",
        duaText: "اللهم لك الحمد على ما يسّرت لنا في عام ٢٠٢٦، وبارك لـ Gal code — أمينة، مريم، فريدة، صوفيا، وفردوس — وارزقهن الثبات والعافية والأخوة الصادقة. آمين.",
    },
};

function applyLanguage(lang, syncCloud = false) {
    const mode = lang === "ar" ? "ar" : "en";
    const t = BILINGUAL_TEXT[mode];
    document.documentElement.lang = mode;
    document.documentElement.dir = mode === "ar" ? "rtl" : "ltr";

    const setElText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    const setElHtml = (id, val) => { const el = document.getElementById(id); if (el) el.innerHTML = val; };

    setElText("hero-title", t.heroTitle);
    setElHtml("hero-subtitle", t.heroSubtitleHtml);
    setElText("audio-heading", t.audioHeading);
    setElText("audio-desc", t.audioDesc);
    setElText("gallery-heading", t.galleryHeading);
    setElText("wishes-heading", t.wishesHeading);
    setElText("wishes-desc", t.wishesDesc);
    setElText("dua-heading", t.duaHeading);
    setElText("dua-text", t.duaText);

    document.querySelectorAll(".countdown-label").forEach((label) => {
        const val = label.getAttribute(mode === "ar" ? "data-ar" : "data-en");
        if (val) label.textContent = val;
    });
    if (langToggleBtn) langToggleBtn.textContent = mode === "ar" ? "English / عربي" : "عربي / English";
    localStorage.setItem(STORAGE_KEYS.lang, mode);
    updateCountdown();
    if (syncCloud) syncCloudPatch({ lang: mode });
}

langToggleBtn?.addEventListener("click", () => {
    const current = localStorage.getItem(STORAGE_KEYS.lang) || "en";
    applyLanguage(current === "en" ? "ar" : "en", true);
});

resetDefaultsBtn?.addEventListener("click", async () => {
    if (!confirm("Reset saved tributes, uploaded photos, gallery, audios, songs, and notes for everyone?")) return;
    Object.values(STORAGE_KEYS).forEach((k) => localStorage.removeItem(k));
    await clearAllMediaBlobs();
    await Promise.all([
        clearCollectionDocs(CLOUD_VOICE_COLLECTION),
        clearCollectionDocs(CLOUD_SONGS_COLLECTION),
        clearCollectionDocs(CLOUD_GALLERY_COLLECTION),
        clearCollectionDocs(CLOUD_WISHES_COLLECTION),
        syncCloudPatch({
            theme: "plum",
            lang: "en",
            tributes: {},
            couplePhotos: { "img-couple-1": [] },
        }),
    ]);
    window.location.reload();
});

applyTheme(localStorage.getItem(STORAGE_KEYS.theme) || "plum");
applyLanguage(localStorage.getItem(STORAGE_KEYS.lang) || "en");

// 1. Tribute & Single Group Photo
const tribute1 = document.getElementById("tribute-1");
let savedTributes = JSON.parse(localStorage.getItem(STORAGE_KEYS.tributes)) || {};
if (savedTributes.tribute1 && tribute1) tribute1.textContent = savedTributes.tribute1;

if (tribute1) {
    tribute1.addEventListener("input", () => {
        savedTributes.tribute1 = tribute1.textContent.trim();
        safeSetLocalStorage(STORAGE_KEYS.tributes, savedTributes);
    });
    tribute1.addEventListener("blur", () => {
        savedTributes.tribute1 = tribute1.textContent.trim();
        safeSetLocalStorage(STORAGE_KEYS.tributes, savedTributes);
        syncCloudPatch({ tributes: savedTributes });
    });
}

let savedCouplePhotos = JSON.parse(localStorage.getItem(STORAGE_KEYS.photos)) || { "img-couple-1": [] };
const COUPLE_DELETE_BUTTON_MAP = { "img-couple-1": "delete-couple-1-btn" };

function syncCoupleDeleteButtonState(imgId) {
    const btn = document.getElementById(COUPLE_DELETE_BUTTON_MAP[imgId]);
    if (!btn) return;
    const list = Array.isArray(savedCouplePhotos[imgId]) ? savedCouplePhotos[imgId] : [];
    btn.disabled = list.length === 0;
}

function appendCoupleExtraPhoto(imgId, entry) {
    const originalImg = document.getElementById(imgId);
    const frame = originalImg ? originalImg.parentElement : null;
    if (!frame || !entry || !entry.src) return;
    if (frame.querySelector(`img[data-couple-upload-id="${entry.id}"]`)) return;

    const extraImg = document.createElement("img");
    extraImg.src = entry.src;
    extraImg.alt = entry.alt || "Uploaded Photo";
    extraImg.dataset.coupleUploadId = entry.id;
    extraImg.dataset.isUploadedCouple = "true";
    frame.appendChild(extraImg);
    syncCoupleDeleteButtonState(imgId);
}

async function deleteCoupleUploadedPhoto(imgId, uploadId) {
    const list = Array.isArray(savedCouplePhotos[imgId]) ? savedCouplePhotos[imgId] : [];
    const target = uploadId ? list.find((item) => item.id === uploadId) : list[list.length - 1];
    if (!target) return;

    savedCouplePhotos[imgId] = list.filter((item) => item.id !== target.id);
    safeSetLocalStorage(STORAGE_KEYS.photos, savedCouplePhotos);

    document.getElementById(imgId)?.parentElement
        ?.querySelector(`img[data-couple-upload-id="${target.id}"]`)?.remove();

    if (target.dbKey) await deleteMediaBlob(target.dbKey);
    syncCoupleDeleteButtonState(imgId);
    await syncCloudPatch({ couplePhotos: savedCouplePhotos });
}

document.getElementById(COUPLE_DELETE_BUTTON_MAP["img-couple-1"])?.addEventListener("click", async () => {
    if ((savedCouplePhotos["img-couple-1"] || []).length === 0) return;
    if (!confirm("Delete the most recently uploaded photo for this card?")) return;
    await deleteCoupleUploadedPhoto("img-couple-1");
});
syncCoupleDeleteButtonState("img-couple-1");

async function previewImage(event, imgId) {
    const file = event.target.files[0];
    if (!file) return;

    const uploadId = `up-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const dbKey = `couple-${imgId}-${uploadId}`;
    await saveMediaBlob(dbKey, file);

    const cloudUrl = await uploadFileToCloud(`couple-${imgId}`, file, "image", file.name);
    const displaySrc = cloudUrl || URL.createObjectURL(file);

    const entry = {
        id: uploadId,
        dbKey,
        src: cloudUrl || null,
        alt: file.name.replace(/\.[^.]+$/, "") || "Uploaded Photo",
    };

    if (!Array.isArray(savedCouplePhotos[imgId])) savedCouplePhotos[imgId] = [];
    savedCouplePhotos[imgId].push(entry);
    safeSetLocalStorage(STORAGE_KEYS.photos, savedCouplePhotos);
    appendCoupleExtraPhoto(imgId, { ...entry, src: displaySrc });

    if (cloudUrl) await syncCloudPatch({ couplePhotos: savedCouplePhotos });
    event.target.value = "";
}
window.previewImage = previewImage;

// 2. Live Voice Notes
const audioUpload = document.getElementById("audio-upload");
const audioPlayer = document.getElementById("audio-player");
const downloadAudioBtn = document.getElementById("download-audio-btn");
const speedToggleBtn = document.getElementById("speed-toggle-btn");
const resetAudioBtn = document.getElementById("reset-audio-btn");
const audioDescEl = document.getElementById("audio-desc");
const voiceSpeakerInput = document.getElementById("voice-speaker-input");
const voiceNotesList = document.getElementById("voice-notes-list");
const recordBtn = document.getElementById("record-btn");
const recordTimerEl = document.getElementById("record-timer");

let savedVoiceNotes = JSON.parse(localStorage.getItem(STORAGE_KEYS.voiceNotes)) || [];
let isFastSpeed = false;
let mediaRecorder;
let audioChunks = [];
let recordSeconds = 0;
let recordInterval = null;

function setAudioStatus(message) {
    if (!audioDescEl) return;
    if (message) audioDescEl.textContent = message;
    else {
        const mode = localStorage.getItem(STORAGE_KEYS.lang) === "ar" ? "ar" : "en";
        audioDescEl.textContent = BILINGUAL_TEXT[mode].audioDesc;
    }
}

function saveVoiceNotesLocal() {
    safeSetLocalStorage(STORAGE_KEYS.voiceNotes, savedVoiceNotes);
}

async function renderVoiceNotes() {
    if (!voiceNotesList) return;
    voiceNotesList.innerHTML = "";

    for (const item of savedVoiceNotes) {
        let src = item.url || "";
        if (!src && item.dbKey) {
            const blob = await getMediaBlob(item.dbKey);
            if (blob) src = URL.createObjectURL(blob);
        }
        if (!src) continue;

        const card = document.createElement("div");
        card.className = "voice-note-card";

        const header = document.createElement("div");
        header.className = "voice-note-header";
        const author = document.createElement("strong");
        author.textContent = item.speaker || "Gal code Member";
        const badge = document.createElement("span");
        badge.className = "voice-note-music";
        badge.textContent = "Voice Note";
        header.appendChild(author);
        header.appendChild(badge);

        const player = document.createElement("audio");
        player.controls = true;
        player.preload = "metadata";
        player.src = src;
        player.playbackRate = isFastSpeed ? 1.25 : 1.0;
        player.addEventListener("play", () => {
            pauseContainerAudios(voiceNotesList, player);
            pauseContainerAudios(songsListEl);
            if (audioPlayer && !audioPlayer.paused) audioPlayer.pause();
        });

        const actions = document.createElement("div");
        actions.className = "voice-note-actions";

        const dlBtn = document.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "btn-outline";
        dlBtn.textContent = "Download";
        dlBtn.addEventListener("click", () => {
            const a = document.createElement("a");
            a.href = src;
            a.download = item.fileName || "voice-note.mp3";
            a.target = "_blank";
            a.click();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-outline btn-danger-outline";
        delBtn.textContent = "Delete";
        delBtn.addEventListener("click", async () => {
            if (!confirm(`Delete voice note from ${item.speaker || "this member"} for everyone?`)) return;
            pendingCloudIds.delete(item.id);
            savedVoiceNotes = savedVoiceNotes.filter((v) => v.id !== item.id);
            saveVoiceNotesLocal();
            if (item.dbKey) await deleteMediaBlob(item.dbKey);
            await renderVoiceNotes();
            await removeDoc(CLOUD_VOICE_COLLECTION, item.id);
        });

        actions.appendChild(dlBtn);
        actions.appendChild(delBtn);
        card.appendChild(header);
        card.appendChild(player);
        card.appendChild(actions);
        voiceNotesList.appendChild(card);
    }
}

speedToggleBtn?.addEventListener("click", () => {
    isFastSpeed = !isFastSpeed;
    if (audioPlayer) audioPlayer.playbackRate = isFastSpeed ? 1.25 : 1.0;
    voiceNotesList?.querySelectorAll("audio").forEach((el) => { el.playbackRate = isFastSpeed ? 1.25 : 1.0; });
    speedToggleBtn.textContent = isFastSpeed ? "Speed: 1.25x" : "Speed: 1x";
});

async function addVoiceNoteEntry(fileOrBlob, fileName, speaker) {
    const id = `vn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const dbKey = `voice-${id}`;
    const cleanSpeaker = (speaker || "").trim() || "Gal code Member";

    pendingCloudIds.add(id);
    await saveMediaBlob(dbKey, fileOrBlob);
    const localUrl = URL.createObjectURL(fileOrBlob);
    if (audioPlayer) {
        audioPlayer.src = localUrl;
        audioPlayer.playbackRate = isFastSpeed ? 1.25 : 1.0;
    }

    setAudioStatus(`Uploading ${cleanSpeaker}'s voice note...`);
    const cloudUrl = await uploadFileToCloud(`voice-${id}`, fileOrBlob, "auto", fileName);
    const finalName = cloudUrl && /\.mp3$/i.test(cloudUrl)
        ? fileName.replace(/\.(webm|ogg)$/i, ".mp3")
        : fileName;

    const entry = {
        id,
        dbKey,
        speaker: cleanSpeaker,
        fileName: finalName,
        url: cloudUrl || "",
        createdAt: Date.now(),
    };

    savedVoiceNotes = [entry, ...savedVoiceNotes.filter((v) => v.id !== id)];
    saveVoiceNotesLocal();
    await renderVoiceNotes();

    if (cloudUrl) {
        const ok = await upsertDoc(CLOUD_VOICE_COLLECTION, id, {
            id,
            speaker: cleanSpeaker,
            fileName: finalName,
            url: cloudUrl,
            createdAt: entry.createdAt,
        });
        if (ok) {
            setAudioStatus("Voice note live for everyone!");
            setTimeout(() => {
                pendingCloudIds.delete(id);
                setAudioStatus("");
            }, 2500);
        } else {
            pendingCloudIds.delete(id);
            setAudioStatus("Uploaded, retry sync.");
        }
    } else {
        pendingCloudIds.delete(id);
        setAudioStatus("");
        alert(`Saved locally, cloud upload failed: ${lastCloudUploadError || "Check connection."}`);
    }
}

audioUpload?.addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    await addVoiceNoteEntry(file, file.name || "voice-note.mp3", voiceSpeakerInput?.value || "");
    event.target.value = "";
});

downloadAudioBtn?.addEventListener("click", () => {
    const latest = savedVoiceNotes[0];
    const src = audioPlayer?.src || latest?.url;
    if (!src) return alert("Record or upload a voice note first.");
    const a = document.createElement("a");
    a.href = src;
    a.download = latest?.fileName || "voice-greeting.mp3";
    a.target = "_blank";
    a.click();
});

function getSupportedAudioMimeType() {
    if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return "";
    return ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]
        .find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

function formatTimer(sec) {
    return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
}

function stopRecordTimer() {
    if (recordInterval) { clearInterval(recordInterval); recordInterval = null; }
}

resetAudioBtn?.addEventListener("click", async () => {
    if (savedVoiceNotes.length === 0) return;
    if (!confirm("Delete ALL voice notes for everyone?")) return;
    for (const v of savedVoiceNotes) {
        pendingCloudIds.delete(v.id);
        if (v.dbKey) await deleteMediaBlob(v.dbKey);
    }
    savedVoiceNotes = [];
    saveVoiceNotesLocal();
    await renderVoiceNotes();
    await clearCollectionDocs(CLOUD_VOICE_COLLECTION);
});

recordBtn?.addEventListener("click", async () => {
    if (mediaRecorder && mediaRecorder.state === "recording") {
        mediaRecorder.stop();
        stopRecordTimer();
        recordBtn.textContent = "Start Recording";
        return;
    }
    try {
        pauseContainerAudios(songsListEl);
        pauseContainerAudios(voiceNotesList);
        if (audioPlayer && !audioPlayer.paused) audioPlayer.pause();

        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mime = getSupportedAudioMimeType();
        mediaRecorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        audioChunks = [];

        mediaRecorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) audioChunks.push(e.data); };
        mediaRecorder.onstop = async () => {
            stream.getTracks().forEach((track) => track.stop());
            stopRecordTimer();
            if (audioChunks.length === 0) return;

            const rawType = mediaRecorder.mimeType || audioChunks[0].type || "audio/webm";
            const cleanType = rawType.split(";")[0];
            const ext = cleanType.includes("mp4") || cleanType.includes("m4a") ? "m4a"
                : cleanType.includes("ogg") ? "ogg" : "webm";

            const speaker = voiceSpeakerInput?.value || "";
            const slug = (speaker || "galcode").toLowerCase().replace(/[^a-z0-9]+/g, "-");
            const fileName = `voice-${slug}-${Date.now()}.${ext}`;
            const blob = new Blob(audioChunks, { type: cleanType });
            await addVoiceNoteEntry(new File([blob], fileName, { type: cleanType }), fileName, speaker);
        };

        mediaRecorder.start();
        recordSeconds = 0;
        if (recordTimerEl) recordTimerEl.textContent = "00:00";
        recordBtn.textContent = "Stop Recording";
        recordInterval = setInterval(() => {
            recordSeconds += 1;
            if (recordTimerEl) recordTimerEl.textContent = formatTimer(recordSeconds);
        }, 1000);
    } catch (err) {
        stopRecordTimer();
        recordBtn.textContent = "Start Recording";
        alert("Microphone access is required to record an audio message.");
    }
});

renderVoiceNotes();

// 3. Live Shared Songs
const songUploaderInput = document.getElementById("song-uploader-input");
const songUploadInput = document.getElementById("song-upload-input");
const songsListEl = document.getElementById("songs-list");
let savedSongs = JSON.parse(localStorage.getItem(STORAGE_KEYS.songs)) || [];

function saveSongsLocal() { safeSetLocalStorage(STORAGE_KEYS.songs, savedSongs); }

async function renderSongsList() {
    if (!songsListEl) return;
    songsListEl.innerHTML = "";

    for (const song of savedSongs) {
        let src = song.url || "";
        if (!src && song.dbKey) {
            const blob = await getMediaBlob(song.dbKey);
            if (blob) src = URL.createObjectURL(blob);
        }
        if (!src) continue;

        const row = document.createElement("div");
        row.className = "voice-note-card";

        const meta = document.createElement("div");
        meta.className = "voice-note-header";
        const titleEl = document.createElement("strong");
        titleEl.textContent = song.title || "Shared Song";
        const uploaderEl = document.createElement("span");
        uploaderEl.className = "voice-note-music";
        uploaderEl.textContent = `by ${song.uploader || "Gal code Member"}`;
        meta.appendChild(titleEl);
        meta.appendChild(uploaderEl);

        const player = document.createElement("audio");
        player.controls = true;
        player.preload = "metadata";
        player.src = src;
        player.addEventListener("play", () => {
            pauseContainerAudios(songsListEl, player);
            pauseContainerAudios(voiceNotesList);
            if (audioPlayer && !audioPlayer.paused) audioPlayer.pause();
        });

        const actions = document.createElement("div");
        actions.className = "voice-note-actions";
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-outline btn-danger-outline";
        delBtn.textContent = "Remove";
        delBtn.addEventListener("click", async () => {
            if (!confirm(`Remove "${song.title}" for everyone?`)) return;
            pendingCloudIds.delete(song.id);
            savedSongs = savedSongs.filter((x) => x.id !== song.id);
            saveSongsLocal();
            if (song.dbKey) await deleteMediaBlob(song.dbKey);
            await renderSongsList();
            await removeDoc(CLOUD_SONGS_COLLECTION, song.id);
        });

        actions.appendChild(delBtn);
        row.appendChild(meta);
        row.appendChild(player);
        row.appendChild(actions);
        songsListEl.appendChild(row);
    }
}

songUploadInput?.addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;

    const id = `song-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const dbKey = `media-${id}`;
    const uploader = (songUploaderInput?.value || "").trim() || "Gal code Member";
    const title = file.name.replace(/\.[^.]+$/, "") || "Shared Song";

    pendingCloudIds.add(id);
    await saveMediaBlob(dbKey, file);

    // Show immediately from local blob while uploading
    const optimisticEntry = {
        id,
        dbKey,
        uploader,
        title,
        fileName: file.name,
        url: "",
        createdAt: Date.now(),
    };
    savedSongs = [optimisticEntry, ...savedSongs.filter((s) => s.id !== id)];
    saveSongsLocal();
    await renderSongsList();

    const cloudUrl = await uploadFileToCloud(id, file, "auto", file.name);

    if (cloudUrl) {
        const finalEntry = { ...optimisticEntry, url: cloudUrl };
        savedSongs = [finalEntry, ...savedSongs.filter((s) => s.id !== id)];
        saveSongsLocal();
        await renderSongsList();

        const ok = await upsertDoc(CLOUD_SONGS_COLLECTION, id, {
            id,
            uploader,
            title,
            fileName: file.name,
            url: cloudUrl,
            createdAt: finalEntry.createdAt,
        });
        if (!ok) {
            pendingCloudIds.delete(id);
        } else {
            setTimeout(() => pendingCloudIds.delete(id), 4000);
        }
    } else {
        pendingCloudIds.delete(id);
        alert(`Saved locally, cloud upload failed: ${lastCloudUploadError || "Check connection."}`);
    }
    event.target.value = "";
});

renderSongsList();

// 4. Live Gallery
const galleryUpload = document.getElementById("gallery-upload");
const galleryCaptionInput = document.getElementById("gallery-caption-input");
const galleryGrid = document.getElementById("gallery-grid");
const clearGalleryBtn = document.getElementById("clear-gallery-btn");
let savedGallery = JSON.parse(localStorage.getItem(STORAGE_KEYS.gallery)) || [];

async function editGalleryCaptionById(itemId) {
    if (!itemId) return;
    const item = savedGallery.find((g) => g.id === itemId);
    if (!item) return;

    const nextCaption = prompt("Edit photo caption:", item.alt || "2026 Memory");
    if (nextCaption === null) return;

    const trimmed = nextCaption.trim() || "2026 Memory";
    item.alt = trimmed;
    safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);

    const card = galleryGrid?.querySelector(`.gallery-item[data-gallery-id="${itemId}"]`);
    const captionEl = card?.querySelector(".gallery-item-caption");
    const imgEl = card?.querySelector("img");
    if (captionEl) captionEl.textContent = trimmed;
    if (imgEl) imgEl.alt = trimmed;

    if (lightbox?.classList.contains("open")) {
        const active = lightboxItems[lightboxIndex];
        if (active?.galleryId === itemId) {
            active.alt = trimmed;
            if (lightboxCaption) lightboxCaption.textContent = trimmed;
        }
    }

    if (item.src && item.src.startsWith("http")) {
        await upsertDoc(CLOUD_GALLERY_COLLECTION, itemId, {
            id: itemId,
            src: item.src,
            alt: trimmed,
            createdAt: item.createdAt || Date.now(),
        });
    }
}

async function deleteGalleryItemById(itemId) {
    if (!itemId) return;
    pendingCloudIds.delete(itemId);
    const item = savedGallery.find((g) => g.id === itemId);
    savedGallery = savedGallery.filter((g) => g.id !== itemId);
    safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);
    galleryGrid?.querySelector(`.gallery-item[data-gallery-id="${itemId}"]`)?.remove();
    if (item?.dbKey) await deleteMediaBlob(item.dbKey);
    await removeDoc(CLOUD_GALLERY_COLLECTION, itemId);
}

function appendGalleryImage(src, altText, itemId) {
    if (!src || !galleryGrid) return;
    if (itemId && galleryGrid.querySelector(`.gallery-item[data-gallery-id="${itemId}"]`)) return;

    const card = document.createElement("div");
    card.className = "gallery-item";
    if (itemId) card.dataset.galleryId = itemId;

    const img = document.createElement("img");
    img.src = src;
    img.alt = altText || "2026 Memory";
    if (itemId) img.dataset.galleryId = itemId;

    const caption = document.createElement("span");
    caption.className = "gallery-item-caption";
    caption.textContent = altText || "2026 Memory";

    const actionsRow = document.createElement("div");
    actionsRow.className = "gallery-actions-row";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "gallery-edit-btn";
    editBtn.textContent = "Edit Caption";
    editBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        await editGalleryCaptionById(itemId);
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "gallery-delete-btn";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (!confirm("Delete this photo for everyone?")) return;
        await deleteGalleryItemById(itemId);
    });

    actionsRow.appendChild(editBtn);

    card.appendChild(img);
    card.appendChild(caption);
    if (itemId) {
        card.appendChild(actionsRow);
        card.appendChild(delBtn);
    }
    galleryGrid.appendChild(card);
}

galleryUpload?.addEventListener("change", async (event) => {
    const files = Array.from(event.target.files);
    if (files.length === 0) return;
    const customCaption = galleryCaptionInput?.value.trim() || "";

    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const fallbackName = file.name.replace(/\.[^.]+$/, "") || "2026 Memory";
        const captionText = customCaption
            ? (files.length > 1 ? `${customCaption} (${i + 1})` : customCaption)
            : fallbackName;

        const itemId = `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`;
        const dbKey = `gallery-${itemId}`;
        pendingCloudIds.add(itemId);
        await saveMediaBlob(dbKey, file);

        const localUrl = URL.createObjectURL(file);
        const createdAt = Date.now();
        const optimisticEntry = { id: itemId, dbKey, src: localUrl, alt: captionText, createdAt };
        savedGallery.push(optimisticEntry);
        safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);
        appendGalleryImage(localUrl, captionText, itemId);

        const cloudUrl = await uploadFileToCloud(`gallery-${itemId}`, file, "image", file.name);
        if (cloudUrl) {
            const finalEntry = { id: itemId, dbKey, src: cloudUrl, alt: captionText, createdAt };
            savedGallery = savedGallery.map((g) => (g.id === itemId ? finalEntry : g));
            safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);

            const card = galleryGrid?.querySelector(`.gallery-item[data-gallery-id="${itemId}"]`);
            const imgEl = card?.querySelector("img");
            if (imgEl) imgEl.src = cloudUrl;

            await upsertDoc(CLOUD_GALLERY_COLLECTION, itemId, {
                id: itemId, src: cloudUrl, alt: captionText, createdAt,
            });
            setTimeout(() => pendingCloudIds.delete(itemId), 4000);
        } else {
            pendingCloudIds.delete(itemId);
        }
    }
    if (galleryCaptionInput) galleryCaptionInput.value = "";
    galleryUpload.value = "";
});

clearGalleryBtn?.addEventListener("click", async () => {
    if (savedGallery.length === 0 && (!galleryGrid || galleryGrid.children.length === 0)) {
        return alert("The gallery is already empty.");
    }
    if (!confirm("Remove all gallery photos for everyone?")) return;
    const items = [...savedGallery];
    items.forEach((item) => pendingCloudIds.delete(item.id));
    savedGallery = [];
    safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);
    if (galleryGrid) galleryGrid.innerHTML = "";
    for (const item of items) { if (item.dbKey) await deleteMediaBlob(item.dbKey); }
    await clearCollectionDocs(CLOUD_GALLERY_COLLECTION);
});

// 5. Confetti
const canvas = document.getElementById("confetti-canvas");
const ctx = canvas ? canvas.getContext("2d") : null;
let particles = [];
const THEME_CONFETTI_COLORS = {
    plum: ["#f3c6cf", "#e49ab0", "#752b53", "#5c2040", "#fff7fa", "#d97b9c"],
    terracotta: ["#f7dfc6", "#e3b28a", "#9c523b", "#703727", "#fffaf5", "#cf7a5a"],
    teal: ["#ffb5a7", "#f28f7b", "#2a7b88", "#1d5963", "#f4fbfc", "#64b6ac"],
};

function spawnConfettiBurst() {
    if (!canvas || !ctx) return;
    const colors = THEME_CONFETTI_COLORS[document.body.getAttribute("data-theme") || "plum"];
    for (let i = 0; i < 120; i++) {
        particles.push({
            x: canvas.width / 2, y: canvas.height / 3,
            vx: (Math.random() - 0.4) * 5, vy: (Math.random() - 0.7) * 5,
            size: Math.random() * 6 + 3,
            color: colors[Math.floor(Math.random() * colors.length)], life: 100,
        });
    }
}
function resizeCanvas() { if (canvas) { canvas.width = window.innerWidth; canvas.height = window.innerHeight; } }
window.addEventListener("resize", resizeCanvas);
resizeCanvas();
document.getElementById("celebrate-btn")?.addEventListener("click", spawnConfettiBurst);

function animateConfetti() {
    if (canvas && ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        particles = particles.filter((p) => p.life > 0);
        particles.forEach((p) => {
            p.x += p.vx; p.y += p.vy; p.vx *= 0.99; p.vy += 0.01; p.life -= 0.5;
            ctx.fillStyle = p.color; ctx.fillRect(p.x, p.y, p.size, p.size);
        });
    }
    requestAnimationFrame(animateConfetti);
}
animateConfetti();

updateCountdown();
setInterval(updateCountdown, 1000);

// 6. Live Wishes Wall
const wishNameInput = document.getElementById("wish-name");
const wishTextInput = document.getElementById("wish-text");
const addWishBtn = document.getElementById("add-wish-btn");
const wishList = document.getElementById("wishes-list");

document.getElementById("prompt-chips")?.addEventListener("click", (event) => {
    const chip = event.target.closest(".prompt-chip");
    if (!chip || !wishTextInput) return;
    wishTextInput.value = chip.getAttribute("data-prompt") || "";
    wishTextInput.focus();
});

let savedWishes = JSON.parse(localStorage.getItem(STORAGE_KEYS.wishes)) || [];
function saveWishes() { safeSetLocalStorage(STORAGE_KEYS.wishes, savedWishes); }

function renderAllWishes() {
    if (!wishList) return;
    wishList.innerHTML = "";
    const ordered = [...savedWishes].sort((a, b) => (Boolean(b.pinned) - Boolean(a.pinned)) || (b.id - a.id));

    ordered.forEach((wish) => {
        const note = document.createElement("div");
        note.className = wish.pinned ? "wish-note pinned" : "wish-note";
        const author = document.createElement("strong");
        author.textContent = wish.pinned ? `★ ${wish.name}` : wish.name;
        const message = document.createElement("p");
        message.textContent = wish.text;
        const actions = document.createElement("div");
        actions.className = "wish-note-actions";

        const pinBtn = document.createElement("button");
        pinBtn.type = "button";
        pinBtn.className = wish.pinned ? "pin-wish-btn active" : "pin-wish-btn";
        pinBtn.textContent = wish.pinned ? "Pinned" : "Pin";
        pinBtn.addEventListener("click", async () => {
            const updated = { ...wish, pinned: !wish.pinned };
            savedWishes = savedWishes.map((item) => (item.id === wish.id ? updated : item));
            saveWishes();
            renderAllWishes();
            await upsertDoc(CLOUD_WISHES_COLLECTION, `wish-${wish.id}`, updated);
        });

        const deleteBtn = document.createElement("button");
        deleteBtn.type = "button";
        deleteBtn.className = "delete-wish-btn";
        deleteBtn.textContent = "Delete";
        deleteBtn.addEventListener("click", async () => {
            pendingCloudIds.delete(`wish-${wish.id}`);
            savedWishes = savedWishes.filter((item) => item.id !== wish.id);
            saveWishes();
            renderAllWishes();
            await removeDoc(CLOUD_WISHES_COLLECTION, `wish-${wish.id}`);
        });

        actions.appendChild(pinBtn);
        actions.appendChild(deleteBtn);
        note.appendChild(author);
        note.appendChild(message);
        note.appendChild(actions);
        wishList.appendChild(note);
    });
}
renderAllWishes();

addWishBtn?.addEventListener("click", async () => {
    const name = wishNameInput?.value.trim() || "";
    const text = wishTextInput?.value.trim() || "";
    if (!name || !text) return alert("Please enter both your name and a wish or gratitude note.");
    const newWish = { id: Date.now(), name, text, pinned: false };
    const pKey = `wish-${newWish.id}`;
    pendingCloudIds.add(pKey);
    savedWishes.unshift(newWish);
    saveWishes();
    renderAllWishes();
    await upsertDoc(CLOUD_WISHES_COLLECTION, pKey, newWish);
    setTimeout(() => pendingCloudIds.delete(pKey), 4000);
    if (wishNameInput) wishNameInput.value = "";
    if (wishTextInput) wishTextInput.value = "";
});

document.getElementById("copy-wishes-btn")?.addEventListener("click", async () => {
    if (savedWishes.length === 0) return alert("There are no notes to copy yet.");
    const text = savedWishes.map((w, i) => `${i + 1}. ${w.name}: ${w.text}`).join("\n\n");
    try { await navigator.clipboard.writeText(text); alert("Copied."); } catch (e) {}
});

document.getElementById("download-wishes-btn")?.addEventListener("click", () => {
    if (savedWishes.length === 0) return alert("There are no notes to download yet.");
    const blob = new Blob([savedWishes.map((w, i) => `${i + 1}. ${w.name}: ${w.text}`).join("\n\n")], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "galcode-2026-wishes.txt";
    a.click();
});

document.getElementById("clear-wishes-btn")?.addEventListener("click", async () => {
    if (savedWishes.length === 0) return alert("No notes to clear.");
    if (!confirm("Delete all notes for everyone?")) return;
    savedWishes.forEach((w) => pendingCloudIds.delete(`wish-${w.id}`));
    savedWishes = [];
    saveWishes();
    renderAllWishes();
    await clearCollectionDocs(CLOUD_WISHES_COLLECTION);
});

// Export / Import Backup
document.getElementById("export-backup-btn")?.addEventListener("click", () => {
    const payload = {
        exportedAt: new Date().toISOString(),
        theme: localStorage.getItem(STORAGE_KEYS.theme) || "plum",
        lang: localStorage.getItem(STORAGE_KEYS.lang) || "en",
        tributes: savedTributes,
        couplePhotos: savedCouplePhotos,
        gallery: savedGallery,
        wishes: savedWishes,
        songs: savedSongs,
        voiceNotes: savedVoiceNotes,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "galcode-2027-backup.json";
    a.click();
});

document.getElementById("import-backup-input")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
        const data = JSON.parse(await file.text());
        if (data.theme) applyTheme(data.theme, true);
        if (data.lang) applyLanguage(data.lang, true);
        if (data.tributes && typeof data.tributes === "object") {
            savedTributes = data.tributes;
            safeSetLocalStorage(STORAGE_KEYS.tributes, savedTributes);
            if (tribute1 && savedTributes.tribute1) tribute1.textContent = savedTributes.tribute1;
            await syncCloudPatch({ tributes: savedTributes });
        }
        if (Array.isArray(data.wishes)) {
            savedWishes = data.wishes;
            saveWishes();
            renderAllWishes();
            for (const w of savedWishes) await upsertDoc(CLOUD_WISHES_COLLECTION, `wish-${w.id}`, w);
        }
        if (Array.isArray(data.gallery)) {
            savedGallery = data.gallery;
            safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);
            if (galleryGrid) galleryGrid.innerHTML = "";
            savedGallery.forEach((g) => appendGalleryImage(g.src, g.alt, g.id));
            for (const g of savedGallery) {
                if (g.src?.startsWith("http")) await upsertDoc(CLOUD_GALLERY_COLLECTION, g.id, g);
            }
        }
        alert("Backup imported.");
    } catch (err) {
        alert("Could not import backup JSON.");
    }
    event.target.value = "";
});

// Real-time Firestore Listeners
function startLiveListeners() {
    if (!isCloudSyncEnabled()) return;
    const { db, firestore: { doc, collection, onSnapshot, query, orderBy } } = getCloud();

    // Shared state (theme, lang, tributes, group card photo)
    onSnapshot(doc(db, CLOUD_STATE_COLLECTION, CLOUD_STATE_DOC_ID), (snap) => {
        if (!snap.exists()) return;
        const remote = snap.data();
        if (remote.theme) applyTheme(remote.theme, false);
        if (remote.lang) applyLanguage(remote.lang, false);
        if (remote.tributes?.tribute1 && tribute1 && document.activeElement !== tribute1) {
            tribute1.textContent = remote.tributes.tribute1;
            savedTributes = remote.tributes;
            safeSetLocalStorage(STORAGE_KEYS.tributes, savedTributes);
        }
        if (remote.couplePhotos?.["img-couple-1"]) {
            const list = remote.couplePhotos["img-couple-1"];
            const frame = document.getElementById("img-couple-1")?.parentElement;
            frame?.querySelectorAll('img[data-is-uploaded-couple="true"]').forEach((el) => el.remove());
            savedCouplePhotos = { "img-couple-1": list };
            safeSetLocalStorage(STORAGE_KEYS.photos, savedCouplePhotos);
            list.forEach((entry) => appendCoupleExtraPhoto("img-couple-1", entry));
            syncCoupleDeleteButtonState("img-couple-1");
        }
    });

    // Live Voice Notes
    onSnapshot(query(collection(db, CLOUD_VOICE_COLLECTION), orderBy("createdAt", "desc")), async (snap) => {
        const remoteItems = snap.docs.map((d) => d.data()).filter((v) => v && v.id && v.url);
        savedVoiceNotes = mergeSnapshotItems(
            remoteItems,
            savedVoiceNotes,
            (v) => v.id,
            (_v, key) => key,
            (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
        );
        saveVoiceNotesLocal();
        await renderVoiceNotes();
    });

    // Live Songs
    onSnapshot(query(collection(db, CLOUD_SONGS_COLLECTION), orderBy("createdAt", "desc")), async (snap) => {
        const remoteItems = snap.docs.map((d) => d.data()).filter((s) => s && s.id && s.url);
        savedSongs = mergeSnapshotItems(
            remoteItems,
            savedSongs,
            (s) => s.id,
            (_s, key) => key,
            (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
        );
        saveSongsLocal();
        await renderSongsList();
    });

    // Live Gallery
    onSnapshot(query(collection(db, CLOUD_GALLERY_COLLECTION), orderBy("createdAt", "asc")), (snap) => {
        const remoteItems = snap.docs.map((d) => d.data()).filter((g) => g && g.id && g.src);
        savedGallery = mergeSnapshotItems(
            remoteItems,
            savedGallery,
            (g) => g.id,
            (_g, key) => key,
            (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
        );
        safeSetLocalStorage(STORAGE_KEYS.gallery, savedGallery);
        if (galleryGrid) galleryGrid.innerHTML = "";
        savedGallery.forEach((item) => appendGalleryImage(item.src, item.alt, item.id));
    });

    // Live Wishes
    onSnapshot(query(collection(db, CLOUD_WISHES_COLLECTION), orderBy("id", "desc")), (snap) => {
        const remoteItems = snap.docs.map((d) => d.data()).filter((w) => w && w.id !== undefined);
        savedWishes = mergeSnapshotItems(
            remoteItems,
            savedWishes,
            (w) => String(w.id),
            (_w, key) => `wish-${key}`,
            (a, b) => (Boolean(b.pinned) - Boolean(a.pinned)) || (Number(b.id) - Number(a.id))
        );
        saveWishes();
        renderAllWishes();
    });
}

// Lightbox
const lightbox = document.getElementById("lightbox");
const lightboxImg = document.getElementById("lightbox-img");
const lightboxCaption = document.getElementById("lightbox-caption");
let lightboxItems = [];
let lightboxIndex = 0;

function collectLightboxItems() {
    return Array.from(document.querySelectorAll(".photo-frame img, .gallery-grid img")).map((img) => ({
        el: img, src: img.src, alt: img.alt || "Photo", galleryId: img.dataset.galleryId || null,
    }));
}

function showLightboxAt(index) {
    lightboxItems = collectLightboxItems();
    if (lightboxItems.length === 0) return;
    lightboxIndex = ((index % lightboxItems.length) + lightboxItems.length) % lightboxItems.length;
    const item = lightboxItems[lightboxIndex];
    if (lightboxImg) lightboxImg.src = item.src;
    if (lightboxCaption) lightboxCaption.textContent = item.alt;
    const editBtn = document.getElementById("lightbox-edit-caption");
    const delBtn = document.getElementById("lightbox-delete");
    if (editBtn) editBtn.hidden = !item.galleryId;
    if (delBtn) delBtn.hidden = !item.galleryId;
}

document.addEventListener("click", (event) => {
    const img = event.target.closest(".photo-frame img, .gallery-grid img");
    if (img && !event.target.closest("button")) {
        lightboxItems = collectLightboxItems();
        showLightboxAt(Math.max(0, lightboxItems.findIndex((x) => x.el === img)));
        lightbox?.classList.add("open");
    }
});

document.getElementById("lightbox-close")?.addEventListener("click", () => lightbox?.classList.remove("open"));
document.getElementById("lightbox-prev")?.addEventListener("click", () => showLightboxAt(lightboxIndex - 1));
document.getElementById("lightbox-next")?.addEventListener("click", () => showLightboxAt(lightboxIndex + 1));
document.getElementById("lightbox-edit-caption")?.addEventListener("click", async () => {
    const item = lightboxItems[lightboxIndex];
    if (!item?.galleryId) return;
    await editGalleryCaptionById(item.galleryId);
});
document.getElementById("lightbox-download")?.addEventListener("click", () => {
    const item = lightboxItems[lightboxIndex];
    if (!item?.src) return;
    const a = document.createElement("a");
    a.href = item.src;
    a.download = "galcode-photo.jpg";
    a.target = "_blank";
    a.click();
});
document.getElementById("lightbox-delete")?.addEventListener("click", async () => {
    const item = lightboxItems[lightboxIndex];
    if (!item?.galleryId || !confirm("Delete this photo for everyone?")) return;
    await deleteGalleryItemById(item.galleryId);
    lightbox?.classList.remove("open");
});

window.addEventListener("DOMContentLoaded", startLiveListeners);