lucide.createIcons();

let ws;
let currentAudio = null;
let mediaRecorder = null;
let audioChunks = [];
let mediaStream = null;
let isListening = false;
let sessionStartTime = null;
let timerInterval = null;
let transcript = [];
let interviewDone = false;

const BASE_API_URL = "http://127.0.0.1:8000";
const WS_URL = "ws://127.0.0.1:8000/ws/interview";

const CRITERIA_LABELS = {
    communication_skills: ["Communication Skills", 25],
    confidence_and_clarity: ["Confidence & Clarity", 15],
    self_awareness: ["Self-Awareness", 15],
    career_goals_and_ambition: ["Career Goals & Ambition", 15],
    company_and_role_interest: ["Company & Role Interest", 15],
    problem_solving_and_attitude: ["Problem-Solving & Attitude", 15],
};

const visualizer = document.getElementById('audioVisualizer');
function startVisualizer() { if (visualizer) visualizer.classList.add('active'); }
function stopVisualizer() { if (visualizer) visualizer.classList.remove('active'); }

function startSessionTimer() {
    sessionStartTime = Date.now();
    const statusText = document.getElementById('statusText');

    timerInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - sessionStartTime) / 1000);
        const minutes = String(Math.floor(elapsed / 60)).padStart(2, '0');
        const seconds = String(elapsed % 60).padStart(2, '0');
        if (statusText) statusText.innerText = `Live Session (${minutes}:${seconds})`;
    }, 1000);
}

function stopSessionTimer() {
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
}

function stopRecordingCleanup() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        mediaRecorder.onstop = null;
        try { mediaRecorder.stop(); } catch (_) {}
    }
    if (mediaStream) {
        mediaStream.getTracks().forEach(track => track.stop());
        mediaStream = null;
    }
    mediaRecorder = null;
    audioChunks = [];
    isListening = false;
    const micBtn = document.getElementById('micBtn');
    if (micBtn) micBtn.classList.remove('active');
}

function handleFileSelect(event) {
    const file = event.target.files[0];
    const display = document.getElementById('fileNameDisplay');
    if (display) display.innerText = file ? `Selected: ${file.name}` : '';
}

async function handleFormSubmit(event) {
    event.preventDefault();

    const startBtn = document.getElementById('startBtn');
    startBtn.disabled = true;
    startBtn.innerHTML = `<span>Processing...</span>`;

    transcript = [];
    interviewDone = false;

    const scoreBtn = document.getElementById('scoreBtn');
    const scoreBox = document.getElementById('scoreBox');
    const userInput = document.getElementById('userInput');
    const micBtn = document.getElementById('micBtn');

    if (scoreBtn) {
        scoreBtn.style.display = 'none';
        scoreBtn.disabled = false;
        scoreBtn.innerHTML = '<span>Generate Scorecard</span>';
    }
    if (scoreBox) scoreBox.innerHTML = '';
    if (userInput) {
        userInput.disabled = false;
        userInput.placeholder = 'Type response or click Mic...';
    }
    if (micBtn) micBtn.disabled = false;

    const name = document.getElementById('candidateName').value;
    const jd = document.getElementById('jobDesc').value;
    const pdfFile = document.getElementById('resumeFile').files[0];
    const textResume = document.getElementById('resumeText').value;

    const formData = new FormData();
    formData.append("candidate_name", name);
    formData.append("job_description", jd);
    formData.append("resume_text", textResume);
    if (pdfFile) {
        formData.append("resume_file", pdfFile);
    }

    try {
        const response = await fetch(`${BASE_API_URL}/api/upload-context`, {
            method: "POST",
            body: formData
        });

        const data = await response.json();
        if (data.status === "success") {
            startWebSocketSession(data);
        }
    } catch (err) {
        console.error("Upload error:", err);
        alert("Failed to connect to backend server at http://127.0.0.1:8000");
        startBtn.disabled = false;
        startBtn.innerHTML = `<span>Initialize Session</span><i data-lucide="arrow-right" size="18"></i>`;
        lucide.createIcons();
    }
}

function playBase64Audio(base64Audio) {
    if (!base64Audio) {
        stopVisualizer();
        return;
    }
    if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
    }
    currentAudio = new Audio("data:audio/mp3;base64," + base64Audio);

    startVisualizer();
    currentAudio.onended = () => {
        stopVisualizer();
    };
    currentAudio.play().catch(err => {
        console.error("Audio Playback Error:", err);
        stopVisualizer();
    });
}

function startWebSocketSession(contextData) {
    document.getElementById('setupPanel').style.display = 'none';
    document.getElementById('interviewPanel').style.display = 'block';

    updateStatus(true, "Connecting...");

    ws = new WebSocket(WS_URL);

    ws.onopen = () => {
        updateStatus(true, "Live Session");
        startSessionTimer();
        ws.send(JSON.stringify({
            candidate_name: contextData.candidate_name,
            resume_context: contextData.resume_context,
            job_description: contextData.job_description
        }));
    };

    ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.stt_warning) {
            alert(data.stt_warning);
            stopVisualizer();
            return;
        }
        if (data.user_transcript) {
            appendMessage('You', data.user_transcript, 'user');
            transcript.push({ role: 'user', text: data.user_transcript });
        }
        if (data.interviewer_text) {
            appendMessage('Sarah (AI Lead)', data.interviewer_text, 'assistant');
            transcript.push({ role: 'assistant', text: data.interviewer_text });
        }
        if (data.done) {
            interviewDone = true;
            stopRecordingCleanup();
            document.getElementById('scoreBtn').style.display = 'flex';
            const userInput = document.getElementById('userInput');
            if (userInput) {
                userInput.disabled = true;
                userInput.placeholder = 'Interview complete.';
            }
            const micBtn = document.getElementById('micBtn');
            if (micBtn) micBtn.disabled = true;
        }
        if (data.audio_b64) {
            playBase64Audio(data.audio_b64);
        } else {
            stopVisualizer();
        }
    };

    ws.onerror = (err) => {
        console.error("WebSocket Error:", err);
        updateStatus(false, "Connection Error");
        stopRecordingCleanup();
        stopSessionTimer();
        stopVisualizer();
    };

    ws.onclose = () => {
        updateStatus(false, "Session Ended");
        stopRecordingCleanup();
        stopSessionTimer();
        stopVisualizer();
    };
}

function sendTextMessage() {
    if (interviewDone) return;
    const input = document.getElementById('userInput');
    const text = input.value.trim();
    if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;

    appendMessage('You', text, 'user');
    transcript.push({ role: 'user', text: text });
    ws.send(JSON.stringify({ user_text: text }));
    input.value = '';
    startVisualizer();
}

async function toggleSpeechRecognition() {
    if (interviewDone || !ws || ws.readyState !== WebSocket.OPEN) return;

    const micBtn = document.getElementById('micBtn');
    const input = document.getElementById('userInput');

    if (isListening && mediaRecorder) {
        mediaRecorder.stop();
        isListening = false;
        micBtn.classList.remove('active');
        stopVisualizer();
        if (input) input.placeholder = 'Transcribing with Whisper...';
        return;
    }

    try {
        mediaStream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1,
            }
        });

        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : 'audio/webm';

        audioChunks = [];
        mediaRecorder = new MediaRecorder(mediaStream, { mimeType });

        mediaRecorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) {
                audioChunks.push(event.data);
            }
        };

        mediaRecorder.onstop = async () => {
            if (mediaStream) {
                mediaStream.getTracks().forEach(track => track.stop());
                mediaStream = null;
            }
            if (input) input.placeholder = 'Type response or click Mic...';

            const blob = new Blob(audioChunks, { type: mimeType });
            audioChunks = [];
            if (blob.size < 1024 || !ws || ws.readyState !== WebSocket.OPEN) return;

            const buffer = await blob.arrayBuffer();
            ws.send(buffer);
        };

        mediaRecorder.start();
        isListening = true;
        micBtn.classList.add('active');
        startVisualizer();
        if (input) input.placeholder = 'Recording... click Mic to send';
    } catch (err) {
        console.error('Microphone error:', err);
        alert('Could not access microphone. Check browser permissions.');
        stopVisualizer();
    }
}

function handleKeyPress(e) {
    if (e.key === 'Enter') {
        sendTextMessage();
    }
}

function appendMessage(sender, text, role) {
    const box = document.getElementById('chatBox');
    if (!box) return;

    const wrapper = document.createElement('div');
    wrapper.className = `msg-wrapper ${role}`;

    const author = document.createElement('div');
    author.className = 'msg-author';
    author.innerText = sender;

    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.innerText = text;

    wrapper.appendChild(author);
    wrapper.appendChild(bubble);
    box.appendChild(wrapper);

    box.scrollTop = box.scrollHeight;
}

function updateStatus(active, text) {
    const dot = document.getElementById('statusDot');
    const label = document.getElementById('statusText');

    if (label) label.innerText = text;
    if (dot) {
        if (active) {
            dot.classList.add('active');
        } else {
            dot.classList.remove('active');
        }
    }
}

function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));
}

function renderListItems(items) {
    if (!Array.isArray(items) || items.length === 0) return '<li>None noted</li>';
    return items.map(item => `<li>${escapeHtml(item)}</li>`).join('');
}

async function getScorecard() {
    const btn = document.getElementById('scoreBtn');
    const box = document.getElementById('scoreBox');
    btn.disabled = true;
    btn.innerHTML = '<span>Generating...</span>';

    try {
        const res = await fetch(`${BASE_API_URL}/api/hr/generate-scorecard`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ transcript })
        });
        const d = await res.json();
        if (!res.ok) throw new Error(d.detail || 'Request failed');

        const scores = d.criteria_scores || {};

        let html = `<table class="score-table">
            <tr><th>Criteria</th><th>Weight</th><th>Score</th></tr>`;

        Object.entries(CRITERIA_LABELS).forEach(([key, [label, weight]]) => {
            const val = scores[key] ?? 0;
            html += `<tr>
                <td>${escapeHtml(label)}</td>
                <td>${weight}%</td>
                <td class="rating">${escapeHtml(val)}/100</td>
            </tr>`;
        });

        html += `<tr class="score-total">
                <td>Overall Score (${escapeHtml(d.hr_recommendation || 'Follow-up')})</td>
                <td>100%</td>
                <td class="rating">${escapeHtml(d.overall_score ?? 0)}/100</td>
            </tr></table>`;

        html += `<div class="score-notes" style="margin-top:14px; background:#fff; border:1px solid var(--card-border); border-radius:12px; padding:14px; font-size:0.9rem;">
            <p><strong>Summary:</strong> ${escapeHtml(d.overall_feedback || '')}</p>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px; margin-top:10px;">
                <div><strong>Strengths</strong><ul style="margin-left:18px; margin-top:4px;">${renderListItems(d.strengths)}</ul></div>
                <div><strong>Areas for Improvement</strong><ul style="margin-left:18px; margin-top:4px;">${renderListItems(d.areas_for_improvement)}</ul></div>
            </div>
        </div>`;

        html += `<button type="button" class="btn-restart" id="restartBtn" onclick="restartInterview()">Restart Interview</button>`;

        box.innerHTML = html;
        btn.style.display = 'none';
    } catch (err) {
        console.error(err);
        alert('Could not generate scorecard: ' + err.message);
        btn.disabled = false;
        btn.innerHTML = '<span>Generate Scorecard</span>';
    }
}

function restartInterview() {
    if (currentAudio) {
        currentAudio.pause();
        currentAudio = null;
    }
    stopRecordingCleanup();
    stopVisualizer();
    stopSessionTimer();

    if (ws) {
        ws.onclose = null;
        ws.onerror = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
        }
        ws = null;
    }

    transcript = [];
    interviewDone = false;

    const chatBox = document.getElementById('chatBox');
    const scoreBox = document.getElementById('scoreBox');
    const scoreBtn = document.getElementById('scoreBtn');
    const userInput = document.getElementById('userInput');
    const micBtn = document.getElementById('micBtn');
    const startBtn = document.getElementById('startBtn');
    const setupPanel = document.getElementById('setupPanel');
    const interviewPanel = document.getElementById('interviewPanel');

    if (chatBox) chatBox.innerHTML = '';
    if (scoreBox) scoreBox.innerHTML = '';
    if (scoreBtn) {
        scoreBtn.style.display = 'none';
        scoreBtn.disabled = false;
        scoreBtn.innerHTML = '<span>Generate Scorecard</span>';
    }
    if (userInput) {
        userInput.value = '';
        userInput.disabled = false;
        userInput.placeholder = 'Type response or click Mic...';
    }
    if (micBtn) {
        micBtn.disabled = false;
        micBtn.classList.remove('active');
    }
    if (startBtn) {
        startBtn.disabled = false;
        startBtn.innerHTML = `<span>Initialize Session</span><i data-lucide="arrow-right" size="18"></i>`;
        lucide.createIcons();
    }

    updateStatus(false, 'Ready');
    if (interviewPanel) interviewPanel.style.display = 'none';
    if (setupPanel) setupPanel.style.display = 'block';
}

// ---- Drag & drop for resume PDF ----
(function setupDropzone() {
    const zone = document.querySelector('.file-dropzone');
    const fileInput = document.getElementById('resumeFile');
    if (!zone || !fileInput) return;

    // Stop the browser from opening a PDF dropped outside the box
    ['dragover', 'drop'].forEach(evt =>
        window.addEventListener(evt, e => e.preventDefault())
    );

    ['dragenter', 'dragover'].forEach(evt =>
        zone.addEventListener(evt, e => {
            e.preventDefault();
            zone.classList.add('dragover');
        })
    );

    ['dragleave', 'drop'].forEach(evt =>
        zone.addEventListener(evt, e => {
            e.preventDefault();
            zone.classList.remove('dragover');
        })
    );

    zone.addEventListener('drop', e => {
        const file = e.dataTransfer.files[0];
        if (!file) return;
        if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
            alert('Please drop a PDF file.');
            return;
        }
        const dt = new DataTransfer();
        dt.items.add(file);
        fileInput.files = dt.files;                  // attach to the real input so the form uploads it
        handleFileSelect({ target: fileInput });   // shows "Selected: filename"
    });
})();