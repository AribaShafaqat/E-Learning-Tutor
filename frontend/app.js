// app.js (module)
import { firebaseConfig } from "./firebaseConfig.js"; 
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js";

import {
  getFirestore,
  collection,
  addDoc,
  query,
  where,
  getDocs,
  orderBy,
  limit
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";

const API_BASE = "http://localhost:5000/api"; // update if backend runs elsewhere

// ---------- Firebase client setup ----------
// const firebaseConfig = {
//   apiKey: "AIzaSyCgrn97T6CXoeuOI0mkT2OdQRk4QMFL0so",
//   authDomain: "e-learning-tutor-dbed7.firebaseapp.com",
//   projectId: "e-learning-tutor-dbed7",
//   storageBucket: "e-learning-tutor-dbed7.firebasestorage.app",
//   messagingSenderId: "672873218146",
//   appId: "1:672873218146:web:97bdf0e1c424355292d13b"
// };

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const db = getFirestore(fbApp);

console.log("Firebase initialized:", fbApp.name);

let currentUserUID = null;

// redirect to auth if not logged in
onAuthStateChanged(auth, user => {
  if (!user) {
    window.location.href = "auth.html";
  } else {
    currentUserUID = user.uid;
    console.log("Logged in user:", user.email, user.uid);
  }
});

// ---------- helpers ----------
function toggleBtn(btn, disabled = true, label = null) {
  if (!btn) return;
  btn.disabled = disabled;
  if (label !== null) btn.innerText = label;
}

async function postJSON(path, body = {}) {
  if (currentUserUID) body.uid = currentUserUID;
  const res = await fetch(API_BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json();
}

// ---------- tab switching ----------
const tabBtns = document.querySelectorAll(".tab-btn");
const tabContents = document.querySelectorAll(".tab-content");
tabBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    tabBtns.forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    tabContents.forEach(s => s.style.display = "none");
    const id = btn.dataset.tab;
    const el = document.getElementById(id);
    if (el) el.style.display = "block";
  });
});

// ---------- logout ----------
const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) logoutBtn.addEventListener("click", async () => {
  await signOut(auth);
  window.location.href = "auth.html";
});

// ---------- Lesson ----------
const lessonBtn = document.getElementById("lessonBtn");
const lessonOutput = document.getElementById("lessonOutput");
if (lessonBtn) {
  lessonBtn.addEventListener("click", async () => {
    const topic = document.getElementById("lessonTopic").value.trim();
    const grade = document.getElementById("lessonGrade").value;
    if (!topic) return lessonOutput.innerText = "Enter a topic.";
    lessonOutput.innerHTML = "Generating lesson…";
    toggleBtn(lessonBtn, true, "Generating…");
    try {
      const j = await postJSON("/lesson", { topic, grade });
      if (j.error) lessonOutput.innerText = "Error: " + j.error;
      else lessonOutput.innerHTML = marked.parse(j.lesson);
      MathJax?.typesetPromise?.();
    } catch (e) {
      lessonOutput.innerText = "Request failed: " + e;
    } finally {
      toggleBtn(lessonBtn, false, "Generate Lesson");
    }
  });
}

// ---------- Practice (MCQs) ----------
// ---------- Practice (MCQs) ----------
const practiceBtn = document.getElementById("practiceBtn");
const practiceOutput = document.getElementById("practiceOutput");
const checkAnswersBtn = document.getElementById("checkAnswersBtn");
const savePracticeBtn = document.getElementById("savePracticeBtn");

let currentPracticeData = [];
let lastAttemptMeta = null;

// Utility: decode HTML entities
function decodeHtmlEntities(str) {
  const txt = document.createElement("textarea");
  txt.innerHTML = str;
  return txt.value;
}

// Helper: map various answer formats to the actual option text (if possible)
function mapAnswerToOptionText(ans, optionValues) {
  if (ans == null) return null;
  ans = String(ans).trim();

  if (!ans) return null;

  // Single letter: A, B, C, D -> index 0..3
  const letterMatch = ans.match(/^[A-Za-z]$/);
  if (letterMatch) {
    const idx = ans.toUpperCase().charCodeAt(0) - 65;
    if (idx >= 0 && idx < optionValues.length) return optionValues[idx];
  }

  // Single number: 1,2,3 -> index 0..n-1
  const numMatch = ans.match(/^\d+$/);
  if (numMatch) {
    const idx = parseInt(ans, 10) - 1;
    if (idx >= 0 && idx < optionValues.length) return optionValues[idx];
  }

  // Formats like "A) text" or "B. text" -> extract trailing text
  const letterThen = ans.match(/^[A-Za-z][\)\.\-:]?\s*(.*)$/);
  if (letterThen && letterThen[1]) {
    const candidate = letterThen[1].trim();
    // if candidate exactly matches an option, return it
    for (const opt of optionValues) {
      if (opt && opt.toLowerCase() === candidate.toLowerCase()) return opt;
    }
    // otherwise return candidate (will be used for fuzzy match)
    return candidate;
  }

  // direct equality with an option (case-insensitive)
  for (const opt of optionValues) {
    if (opt && opt.toLowerCase() === ans.toLowerCase()) return opt;
  }

  // fuzzy contain checks
  for (const opt of optionValues) {
    if (!opt) continue;
    if (opt.toLowerCase().includes(ans.toLowerCase())) return opt;
    if (ans.toLowerCase().includes(opt.toLowerCase())) return opt;
  }

  // fallback: return original string
  return ans;
}

if (practiceBtn) {
  practiceBtn.addEventListener("click", async () => {
    const topic = document.getElementById("practiceTopic").value.trim();
    const difficulty = document.getElementById("practiceDiff").value;
    const adapt_for = document.getElementById("practiceAdapt").checked;
    if (!topic) return (practiceOutput.innerText = "Enter topic.");
    
    practiceOutput.innerHTML = "Generating practice problems…";
    toggleBtn(practiceBtn, true, "Generating…");

    try {
      const j = await postJSON("/practice", { topic, difficulty, adapt_for });
      if (j.error) {
        practiceOutput.innerText = "Error: " + j.error;
        currentPracticeData = [];
        return;
      }

      currentPracticeData = j.problems_json || [];
      if (!Array.isArray(currentPracticeData) || currentPracticeData.length === 0) {
        practiceOutput.innerText = "No practice returned.";
        return;
      }

      // Render practice
      practiceOutput.innerHTML = currentPracticeData.map((p, pi) => {
        const mcqsHtml = (p.mcqs || []).map((m, qi) => {
          const name = `p${pi}_q${qi}`;
          // options may include markdown/HTML; we store plain text as input value
          const opts = (m.options || []).map(opt => {
            const plain = decodeHtmlEntities(opt).trim();
            return `<label class="mcq-option">
                      <input type="radio" name="${name}" value="${plain}" /> ${marked.parseInline(opt)}
                    </label>`;
          }).join("");

          return `<div class="mcq-block">
                    <p><strong>${m.q}</strong></p>
                    ${opts}
                  </div>`;
        }).join("");

        return `<div class="practice-card" data-problem-idx="${pi}">
                  <h4>Problem ${pi+1}</h4>
                  <div class="problem-text">${marked.parse(p.problem || "")}</div>
                  <div class="mcqs">${mcqsHtml}</div>
                </div>`;
      }).join("");

      MathJax?.typesetPromise?.();
      lastAttemptMeta = null;

    } catch (e) {
      practiceOutput.innerText = "Request failed: " + e;
      currentPracticeData = [];
    } finally {
      toggleBtn(practiceBtn, false, "Generate Problems");
    }
  });
}

// ---------- Check Answers ----------
if (checkAnswersBtn) {
  checkAnswersBtn.addEventListener("click", () => {
    if (!currentPracticeData || currentPracticeData.length === 0) return;

    let total = 0, correct = 0;
    const feedback = [];

    currentPracticeData.forEach((p, pi) => {
      (p.mcqs || []).forEach((m, qi) => {
        total++;

        const name = `p${pi}_q${qi}`;
        const sel = document.querySelector(`input[name="${name}"]:checked`);
        const chosen = sel ? decodeHtmlEntities(sel.value).trim() : null;

        // collect all option values (plain text) for this question
        const optionInputs = Array.from(document.getElementsByName(name));
        const optionValues = optionInputs.map(i => decodeHtmlEntities(i.value).trim());

        // normalize backend answer into actual option text if possible
        const rawAnswer = m.answer;
        const correctAnswerText = mapAnswerToOptionText(rawAnswer, optionValues);

        const isCorrect = chosen !== null && correctAnswerText !== null && chosen === correctAnswerText;
        if (isCorrect) correct++;

        // mark options visually: show the correct option and wrongly selected
        optionInputs.forEach(optEl => {
          const label = optEl.closest("label.mcq-option");
          if (!label) return;

          label.classList.remove("correct", "wrong");
          const optVal = decodeHtmlEntities(optEl.value).trim();

          // highlight the authoritative correct option
          if (correctAnswerText !== null && optVal === correctAnswerText) {
            label.classList.add("correct");
          }
          // highlight user's wrong selection
          if (optEl.checked && correctAnswerText !== null && optVal !== correctAnswerText) {
            label.classList.add("wrong");
          }
        });

        feedback.push({
          problemIndex: pi,
          question: m.q,
          chosen,
          answer: correctAnswerText ?? String(rawAnswer).trim(),
          correct: isCorrect
        });
      });
    });

    lastAttemptMeta = {
      total,
      correct,
      feedback,
      topic: document.getElementById("practiceTopic").value.trim()
    };

    // append score summary
    const existingSummary = practiceOutput.querySelector(".output-summary");
    if (existingSummary) existingSummary.remove();

    practiceOutput.insertAdjacentHTML(
      "beforeend",
      `<div class="output-summary"><h3>Score: ${correct}/${total}</h3></div>`
    );

    practiceOutput.scrollTop = practiceOutput.scrollHeight;
  });
}

// save attempts to Firestore (client)
if (savePracticeBtn) {
  savePracticeBtn.addEventListener("click", async () => {
    if (!lastAttemptMeta || !currentUserUID) return alert("No attempt to save or not logged in.");
    try {
      await addDoc(collection(db, "performance"), {
        uid: currentUserUID,
        topic: lastAttemptMeta.topic || "",
        activity_type: "practice_mcq",
        score: lastAttemptMeta.correct / lastAttemptMeta.total,
        total_questions: lastAttemptMeta.total,
        correct_answers: lastAttemptMeta.correct,
        details: lastAttemptMeta.feedback,
        timestamp: new Date().toISOString()
      });
      alert("Attempt saved to performance.");
    } catch (e) {
      console.error(e);
      alert("Failed to save attempt: " + e.message);
    }
  });
}

// ---------- Performance (Chart) ----------
const refreshPerformanceBtn = document.getElementById("refreshPerformanceBtn");
const perfList = document.getElementById("perfList");
const perfChartCtx = document.getElementById("perfChart")?.getContext?.("2d");
let perfChart = null;

async function loadPerformance() {
  if (!currentUserUID) return;
  perfList.innerHTML = "Loading…";
  try {
    const q = query(collection(db, "performance"), where("uid", "==", currentUserUID));
    const snap = await getDocs(q);
    if (snap.empty) {
      perfList.innerHTML = "<div>No performance data yet.</div>";
      if (perfChart) { perfChart.destroy(); perfChart = null; }
      return;
    }
    const rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a,b) => new Date(a.timestamp) - new Date(b.timestamp));
    // build list and chart source
    perfList.innerHTML = rows.map(r => `<div class="perf-row"><div><strong>${r.activity_type}</strong> ${r.topic ? "| "+r.topic:""}</div><div>${(r.correct_answers||0)}/${(r.total_questions||0)} — ${new Date(r.timestamp).toLocaleString()}</div></div>`).join("");

    // chart data: last 12 records
    const last = rows.slice(-12);
    const labels = last.map(r => new Date(r.timestamp).toLocaleDateString());
    const data = last.map(r => (r.correct_answers || 0) / (r.total_questions || 1) * 100);

    if (perfChart) perfChart.destroy();
    perfChart = new Chart(perfChartCtx, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: 'Score (%)',
          data,
          tension: 0.3,
          fill: false,
          borderColor: '#1e88e5',
          backgroundColor: '#1e88e5'
        }]
      },
      options: {
        scales: {
          y: { beginAtZero: true, max: 100 }
        }
      }
    });
  } catch (e) {
    perfList.innerHTML = "Failed to load performance: " + e;
  }
}

if (refreshPerformanceBtn) {
  refreshPerformanceBtn.addEventListener("click", loadPerformance);
}

// ---------- Path ----------
const pathBtn = document.getElementById("pathBtn");
const pathOutput = document.getElementById("pathOutput");
if (pathBtn) {
  pathBtn.addEventListener("click", async () => {
    const subject = document.getElementById("pathSubject").value.trim();
    const level = document.getElementById("pathLevel").value;
    const speed = document.getElementById("pathSpeed").value;
    const weeks = document.getElementById("pathWeeks").value;
    if (!subject) return (pathOutput.innerText = "Enter subject.");
    pathOutput.innerText = "Generating learning path…";
    toggleBtn(pathBtn, true, "Generating…");
    try {
      const j = await postJSON("/path", { subject, level, speed, weeks });
      if (j.error) pathOutput.innerText = "Error: " + j.error;
      else pathOutput.innerHTML = marked.parse(j.path);
      MathJax?.typesetPromise?.();
    } catch (e) {
      pathOutput.innerText = "Request failed: " + e;
    } finally {
      toggleBtn(pathBtn, false, "Generate Path");
    }
  });
}

// ---------- RAG ----------
const ragBtn = document.getElementById("ragBtn");
const ragOutput = document.getElementById("ragOutput");
if (ragBtn) {
  ragBtn.addEventListener("click", async () => {
    const question = document.getElementById("ragQuestion").value.trim();
    const grade = document.getElementById("ragGrade").value;
    if (!question) return (ragOutput.innerText = "Enter question.");
    ragOutput.innerText = "Searching & answering…";
    toggleBtn(ragBtn, true, "Searching…");
    try {
      const j = await postJSON("/rag", { question, grade });
      if (j.error) ragOutput.innerText = "Error: " + j.error;
      else ragOutput.innerHTML = marked.parse(j.answer) + `<p class="msg-meta">Retrieved: ${j.retrieved?.length || 0}</p>`;
      MathJax?.typesetPromise?.();
    } catch (e) {
      ragOutput.innerText = "Request failed: " + e;
    } finally {
      toggleBtn(ragBtn, false, "Search & Answer");
    }
  });
}

// ---------- Chat ----------
const chatBox = document.getElementById("chatBox");
const chatInput = document.getElementById("chatInput");
const chatSend = document.getElementById("chatSend");
let chatHistory = [];

function appendChat(role, content) {
  const row = document.createElement("div");
  row.className = "msg-row " + (role === "user" ? "user" : "bot");
  const bubble = document.createElement("div");
  bubble.className = "msg-bubble " + (role === "user" ? "user" : "bot");
  bubble.innerHTML = marked.parseInline(content);
  row.appendChild(bubble);
  chatBox.appendChild(row);
  chatBox.scrollTop = chatBox.scrollHeight;
}

if (chatSend) {
  chatSend.addEventListener("click", sendChat);
  chatInput.addEventListener("keypress", e => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendChat();
    }
  });
}

async function sendChat() {
  const msg = chatInput.value.trim();
  if (!msg) return;
  appendChat("user", msg);
  chatHistory.push({ role: "user", text: msg });
  chatInput.value = "";

  // typing indicator
  const typingId = "typing-ind";
  const typingEl = document.createElement("div");
  typingEl.className = "msg-row bot";
  typingEl.id = typingId;
  typingEl.innerHTML = `<div class="msg-bubble bot">Tutor is typing…</div>`;
  chatBox.appendChild(typingEl);
  chatBox.scrollTop = chatBox.scrollHeight;

  try {
    const j = await postJSON("/chat", { message: msg, history: chatHistory });
    document.getElementById(typingId)?.remove();
    if (j.error) appendChat("bot", "Error: " + j.error);
    else {
      appendChat("bot", j.reply || "No response.");
      chatHistory.push({ role: "assistant", text: j.reply || "" });
    }
  } catch (e) {
    document.getElementById(typingId)?.remove();
    appendChat("bot", "Request failed: " + e);
  }
}

// On load: select first tab (already visible) and try to fetch perf after auth state settles
setTimeout(() => {
  if (currentUserUID) loadPerformance();
}, 1500);
