import {
    collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot, query, serverTimestamp, runTransaction
} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

// ==========================================
// 1. STATE & CONSTANTS (NSG SMART GUARD)
// ==========================================
export const GuardState = {
    db: null,
    auth: null,
    currentUserData: null,
    campuses: [],
    checkpoints: [],
    routes: [],
    shifts: [],
    checkins: [],
    patrols: [],
    sosList: [],
    auditLogs: [],
    users: [], // Danh sách user có role 'baove' hoặc nhân sự bảo vệ
    activeSubTab: 'dashboard',
    unsubscribers: [],
    initialized: false,
    cameraStream: null,
    scanMode: 'patrol', // 'checkin' | 'patrol'
    currentPosition: null
};

const DEFAULT_CAMPUSES = [
    { name: "Cơ sở chính", code: "CSC", address: "Khuôn viên chính NSG", quotaPerShift: 2, isMain: true, lat: 10.7326, lng: 106.6789 },
    { name: "Cơ sở 2: 89-91 Bùi Minh Trực", code: "CS2", address: "89-91 Bùi Minh Trực, Q.8", quotaPerShift: 1, isMain: false, lat: 10.7382, lng: 106.6541 },
    { name: "Cơ sở 3: Tạ Quang Bửu", code: "CS3", address: "Tạ Quang Bửu, Q.8", quotaPerShift: 1, isMain: false, lat: 10.7351, lng: 106.6632 },
    { name: "Cơ sở 4: Cách Mạng Tháng Tám", code: "CS4", address: "Cách Mạng Tháng Tám", quotaPerShift: 1, isMain: false, lat: 10.7812, lng: 106.6685 },
    { name: "Cơ sở 5: Cư Xá Đô Thành", code: "CS5", address: "Cư Xá Đô Thành, Q.3", quotaPerShift: 1, isMain: false, lat: 10.7725, lng: 106.6814 },
    { name: "Cơ sở 6: Nơ Trang Long", code: "CS6", address: "Nơ Trang Long, Bình Thạnh", quotaPerShift: 1, isMain: false, lat: 10.8124, lng: 106.6968 },
    { name: "Cơ sở 7: Phan Văn Trị", code: "CS7", address: "Phan Văn Trị, Gò Vấp", quotaPerShift: 1, isMain: false, lat: 10.8265, lng: 106.6892 }
];

const SHIFT_TYPES = {
    '24h': { label: 'Ca Trực 24H (06:00 - 06:00 hôm sau)', short: 'Ca 24H', startHour: 6, durationHours: 24 },
    'kip1': { label: 'Kíp 1 (06:00 - 18:00)', short: 'Kíp 1', startHour: 6, durationHours: 12 },
    'kip2': { label: 'Kíp 2 (18:00 - 06:00 hôm sau)', short: 'Kíp 2', startHour: 18, durationHours: 12 }
};

// ==========================================
// 2. HELPERS: DATE, HAVERSINE GPS, ROLE
// ==========================================
function getTodayStr(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().split('T')[0];
}

function getDistanceMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (deg) => deg * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

function formatTs(ts) {
    if (!ts) return '—';
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return d.toLocaleString('vi-VN', { hour12: false });
}

function getGuardRole() {
    return GuardState.currentUserData?.role || 'guest';
}

function isGuardAdmin() {
    return getGuardRole() === 'admin';
}

function isGuardManager() {
    const r = getGuardRole();
    return r === 'admin' || r === 'truongphong' || r === 'phophong';
}

// ==========================================
// 3. INITIALIZATION & REALTIME LISTENERS
// ==========================================
export async function initSmartGuardModule(currentUserData, db, auth) {
    GuardState.currentUserData = currentUserData;
    GuardState.db = db;
    GuardState.auth = auth;

    if (GuardState.initialized) {
        renderSmartGuardUI();
        return;
    }
    GuardState.initialized = true;

    const collections = [
        { name: 'guard_campuses', key: 'campuses' },
        { name: 'guard_checkpoints', key: 'checkpoints' },
        { name: 'guard_routes', key: 'routes' },
        { name: 'guard_shifts', key: 'shifts' },
        { name: 'guard_checkins', key: 'checkins' },
        { name: 'guard_patrols', key: 'patrols' },
        { name: 'guard_sos', key: 'sosList' },
        { name: 'guard_audit_logs', key: 'auditLogs' },
        { name: 'users', key: 'users' }
    ];

    collections.forEach(({ name, key }) => {
        const unsub = onSnapshot(query(collection(db, name)), (snap) => {
            const list = [];
            snap.forEach(d => list.push({ id: d.id, ...d.data() }));
            GuardState[key] = list;
            if (key === 'campuses' && list.length === 0 && isGuardManager()) {
                seedDefaultCampuses();
            }
            renderSmartGuardUI();
        }, (err) => {
            console.warn(`SmartGuard listener [${name}]:`, err.message);
        });
        GuardState.unsubscribers.push(unsub);
    });

    // Mặc định tab theo vai trò
    if (getGuardRole() === 'baove') {
        GuardState.activeSubTab = 'mobile_guard';
    } else {
        GuardState.activeSubTab = 'dashboard';
    }
    renderSmartGuardUI();
}

async function seedDefaultCampuses() {
    if (!GuardState.db) return;
    try {
        for (const c of DEFAULT_CAMPUSES) {
            await addDoc(collection(GuardState.db, 'guard_campuses'), {
                ...c,
                createdAt: serverTimestamp()
            });
        }
    } catch (e) {
        console.warn('Seed campuses skipped:', e.message);
    }
}

// ==========================================
// 4. UI RENDERING & ROLE-BASED ROUTING
// ==========================================
window.switchSmartGuardSubTab = (tabName) => {
    GuardState.activeSubTab = tabName;
    renderSmartGuardUI();
};

export function renderSmartGuardUI() {
    const viewEl = document.getElementById('view-smartguard');
    if (!viewEl || viewEl.classList.contains('hidden')) return;

    const role = getGuardRole();
    const isMobileGuard = (role === 'baove');

    const navBar = document.getElementById('sg-admin-nav');
    const mobilePanel = document.getElementById('sg-view-mobile_guard');
    const adminPanels = [
        'dashboard', 'map', 'checkin', 'shifts', 'routes', 'campuses', 'patrol_logs', 'reports', 'sos'
    ];

    if (isMobileGuard) {
        navBar?.classList.add('hidden');
        adminPanels.forEach(p => document.getElementById(`sg-view-${p}`)?.classList.add('hidden'));
        mobilePanel?.classList.remove('hidden');
        renderMobileGuardView();
        return;
    }

    // Manager / Admin view
    navBar?.classList.remove('hidden');
    mobilePanel?.classList.add('hidden');

    // Cập nhật trạng thái nút sub-tab
    adminPanels.forEach(p => {
        const btn = document.getElementById(`sg-tab-${p}`);
        const panel = document.getElementById(`sg-view-${p}`);
        if (p === GuardState.activeSubTab) {
            btn?.classList.add('bg-indigo-600', 'text-white', 'shadow-sm');
            btn?.classList.remove('bg-white', 'text-slate-600', 'border', 'border-slate-200');
            panel?.classList.remove('hidden');
        } else {
            btn?.classList.remove('bg-indigo-600', 'text-white', 'shadow-sm');
            btn?.classList.add('bg-white', 'text-slate-600', 'border', 'border-slate-200');
            panel?.classList.add('hidden');
        }
    });

    // Render nội dung theo sub-tab đang mở
    switch (GuardState.activeSubTab) {
        case 'dashboard': renderGuardDashboard(); break;
        case 'map': renderGuardMap(); break;
        case 'checkin': renderGuardCheckinMonitor(); break;
        case 'shifts': renderGuardShifts(); break;
        case 'routes': renderGuardRoutes(); break;
        case 'campuses': renderGuardCampusesAndCheckpoints(); break;
        case 'patrol_logs': renderGuardPatrolLogs(); break;
        case 'reports': renderGuardMonthlyReport(); break;
        case 'sos': renderGuardSosList(); break;
    }
}

// ==========================================
// 5. GIAO DIỆN 1: BẢO VỆ (MOBILE APP)
// ==========================================
function renderMobileGuardView() {
    const uid = GuardState.auth?.currentUser?.uid || GuardState.currentUserData?.uid;
    const today = getTodayStr();
    const myCheckin = GuardState.checkins.find(c =>
        c.guardId === uid && c.date === today && (c.status === 'active' || c.status === 'pending_approval')
    );

    const statusBox = document.getElementById('sg-mobile-shift-status');
    const btnCheckin = document.getElementById('sg-btn-mobile-checkin');
    const btnEndShift = document.getElementById('sg-btn-mobile-endshift');
    const btnPatrol = document.getElementById('sg-btn-mobile-patrol');

    if (statusBox) {
        if (!myCheckin) {
            statusBox.innerHTML = `
                <div class="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-800 text-xs">
                    <p class="font-bold text-sm">⏳ Chưa nhận ca hôm nay (${today})</p>
                    <p class="mt-1">Vui lòng quét mã QR Check-in tại chốt trực để kích hoạt phiên trực.</p>
                </div>`;
            btnCheckin?.classList.remove('hidden');
            btnEndShift?.classList.add('hidden');
            btnPatrol?.classList.add('opacity-50');
        } else if (myCheckin.status === 'pending_approval') {
            statusBox.innerHTML = `
                <div class="p-4 rounded-2xl bg-orange-50 border border-orange-200 text-orange-800 text-xs">
                    <p class="font-bold text-sm">🕒 Đang chờ duyệt trực thay / đổi ca</p>
                    <p class="mt-1">Cơ sở: <strong>${myCheckin.campusName}</strong> • Lý do: ${myCheckin.reason || '—'}</p>
                </div>`;
            btnCheckin?.classList.add('hidden');
            btnEndShift?.classList.remove('hidden');
            btnPatrol?.classList.remove('opacity-50');
        } else {
            statusBox.innerHTML = `
                <div class="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs">
                    <p class="font-bold text-sm">✅ Đang trong ca trực (${myCheckin.shiftLabel || 'Ca 24H'})</p>
                    <p class="mt-1">Cơ sở: <strong>${myCheckin.campusName}</strong> • Nhận ca lúc: ${formatTs(myCheckin.checkinAt)}</p>
                </div>`;
            btnCheckin?.classList.add('hidden');
            btnEndShift?.classList.remove('hidden');
            btnPatrol?.classList.remove('opacity-50');
        }
    }

    // Tiến độ tuần tra hôm nay (reset 00:00 mỗi ngày)
    const myPatrolsToday = GuardState.patrols.filter(p => p.guardId === uid && p.date === today);
    const campusCheckpoints = myCheckin
        ? GuardState.checkpoints.filter(cp => cp.campusId === myCheckin.campusId)
        : [];
    const scannedIds = new Set(myPatrolsToday.map(p => p.checkpointId));

    const progressEl = document.getElementById('sg-mobile-patrol-progress');
    if (progressEl) {
        if (campusCheckpoints.length === 0) {
            progressEl.innerHTML = `<p class="text-xs text-slate-400 italic">Nhận ca để hiển thị danh sách chốt tuần tra hôm nay.</p>`;
        } else {
            progressEl.innerHTML = campusCheckpoints.map(cp => {
                const done = scannedIds.has(cp.id);
                return `
                    <div class="flex items-center justify-between p-3 rounded-xl border ${done ? 'bg-emerald-50 border-emerald-200' : 'bg-white border-slate-200'}">
                        <div>
                            <p class="text-xs font-bold text-slate-800">${done ? '🟢' : '🔴'} ${cp.name}</p>
                            <p class="text-[11px] text-slate-500">Mã chốt: ${cp.code} • Bán kính ≤ 20m</p>
                        </div>
                        <span class="text-[10px] font-bold px-2 py-1 rounded-full ${done ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-700'}">
                            ${done ? 'Đã quét' : 'Chưa quét'}
                        </span>
                    </div>`;
            }).join('');
        }
    }

    // Đồng nghiệp đang trực cùng ngày hôm nay (ẩn người nghỉ ca off_duty)
    const colleaguesEl = document.getElementById('sg-mobile-colleagues');
    if (colleaguesEl) {
        const activeToday = GuardState.checkins.filter(c => c.date === today && c.status === 'active' && c.guardId !== uid);
        colleaguesEl.innerHTML = activeToday.length === 0
            ? `<p class="text-xs text-slate-400 italic">Chưa có đồng nghiệp khác nhận ca hôm nay.</p>`
            : activeToday.map(c => `
                <div class="flex items-center justify-between p-2.5 bg-slate-50 rounded-xl border border-slate-100 text-xs">
                    <span class="font-bold text-slate-700">🛡️ ${c.guardName}</span>
                    <span class="text-[11px] text-slate-500">${c.campusName}</span>
                </div>`).join('');
    }
}

// ==========================================
// 6. DASHBOARD 6 NHÓM & CẢNH BÁO QUÁ HẠN
// ==========================================
function renderGuardDashboard() {
    const today = getTodayStr();
    const shiftsToday = GuardState.shifts.filter(s => s.date === today && s.status !== 'off_duty');
    const checkinsToday = GuardState.checkins.filter(c => c.date === today);

    const assignedCount = shiftsToday.length;
    const activeCount = checkinsToday.filter(c => c.status === 'active').length;
    const subCount = checkinsToday.filter(c => c.isSubstitute).length;
    const pendingCount = checkinsToday.filter(c => c.status === 'pending_approval').length;
    const endedCount = checkinsToday.filter(c => c.status === 'ended').length;

    const checkedInGuardIds = new Set(checkinsToday.map(c => c.guardId));
    const notCheckedInCount = shiftsToday.filter(s => !checkedInGuardIds.has(s.guardId)).length;

    const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.innerText = val; };
    setTxt('sg-stat-assigned', assignedCount);
    setTxt('sg-stat-active', activeCount);
    setTxt('sg-stat-sub', subCount);
    setTxt('sg-stat-pending', pendingCount);
    setTxt('sg-stat-notcheckin', notCheckedInCount);
    setTxt('sg-stat-ended', endedCount);

    // Cảnh báo quá hạn tuần tra
    const patrolsToday = GuardState.patrols.filter(p => p.date === today);
    const scannedCpIds = new Set(patrolsToday.map(p => p.checkpointId));
    const overdueCheckpoints = GuardState.checkpoints.filter(cp => !scannedCpIds.has(cp.id));

    const alertBanner = document.getElementById('sg-overdue-banner');
    if (alertBanner) {
        if (overdueCheckpoints.length > 0) {
            alertBanner.classList.remove('hidden');
            alertBanner.innerHTML = `
                <div class="flex items-center justify-between gap-3">
                    <div>
                        <p class="font-extrabold text-xs sm:text-sm">⚠️ CẢNH BÁO TUẦN TRA: Có ${overdueCheckpoints.length} chốt chưa được quét trong ngày hôm nay (${today})</p>
                        <p class="text-[11px] opacity-90 mt-0.5">${overdueCheckpoints.slice(0, 4).map(c => c.name).join(', ')}${overdueCheckpoints.length > 4 ? '...' : ''}</p>
                    </div>
                    <button onclick="window.switchSmartGuardSubTab('map')" class="px-3 py-1.5 bg-white text-rose-700 font-bold text-xs rounded-xl shrink-0">Xem Bản Đồ</button>
                </div>`;
        } else {
            alertBanner.classList.add('hidden');
        }
    }
}

// ==========================================
// 7. BẢN ĐỒ 4 MÀU & BỘ LỌC
// ==========================================
window.focusGuardGoogleMap = (lat, lng) => {
    const iframe = document.getElementById('sg-gmaps-iframe');
    if (iframe && lat && lng) {
        iframe.src = `https://maps.google.com/maps?q=${lat},${lng}&z=18&output=embed`;
    }
};

function renderGuardMap() {
    const dateVal = document.getElementById('sg-map-date')?.value || getTodayStr();
    const campusFilter = document.getElementById('sg-map-campus')?.value || 'all';
    const shiftFilter = document.getElementById('sg-map-shift')?.value || 'all';

    // Populate campus filter
    const campusSelect = document.getElementById('sg-map-campus');
    if (campusSelect && campusSelect.options.length <= 1) {
        GuardState.campuses.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.name;
            campusSelect.appendChild(opt);
        });
    }

    // Cập nhật Google Maps theo cơ sở đang chọn
    if (campusFilter !== 'all') {
        const selectedCampus = GuardState.campuses.find(c => c.id === campusFilter);
        if (selectedCampus?.lat && selectedCampus?.lng) {
            window.focusGuardGoogleMap(selectedCampus.lat, selectedCampus.lng);
        }
    }

    const patrolsOnDate = GuardState.patrols.filter(p =>
        p.date === dateVal && (shiftFilter === 'all' || p.shiftType === shiftFilter)
    );
    const scannedIds = new Set(patrolsOnDate.map(p => p.checkpointId));
    const shiftsOnDate = GuardState.shifts.filter(s => s.date === dateVal);
    const assignedCampuses = new Set(shiftsOnDate.map(s => s.campusId));

    const filteredCps = GuardState.checkpoints.filter(cp => campusFilter === 'all' || cp.campusId === campusFilter);
    const gridEl = document.getElementById('sg-map-grid');
    if (!gridEl) return;

    if (filteredCps.length === 0) {
        gridEl.innerHTML = `<div class="col-span-full p-8 text-center text-slate-400 text-xs italic bg-white rounded-2xl border border-slate-200">Chưa có chốt tuần tra nào. Vào mục "Cơ Sở & Chốt QR" để thêm chốt.</div>`;
        return;
    }

    gridEl.innerHTML = filteredCps.map(cp => {
        const campus = GuardState.campuses.find(c => c.id === cp.campusId);
        const isScanned = scannedIds.has(cp.id);
        const isAssigned = assignedCampuses.has(cp.campusId);

        let colorClass = 'bg-slate-100 border-slate-300 text-slate-700';
        let badge = '⚫ Chưa phân công';
        if (isScanned) {
            colorClass = 'bg-emerald-50 border-emerald-300 text-emerald-900';
            badge = '🟢 Đã quét trong ngày';
        } else if (isAssigned) {
            const hour = new Date().getHours();
            if (dateVal === getTodayStr() && hour >= 16) {
                colorClass = 'bg-amber-50 border-amber-300 text-amber-900';
                badge = '🟠 Gần đến hạn';
            } else {
                colorClass = 'bg-rose-50 border-rose-300 text-rose-900';
                badge = '🔴 Chưa quét / Quá hạn';
            }
        }

        const gmapsUrl = `https://www.google.com/maps?q=${cp.lat},${cp.lng}`;
        return `
            <div class="p-4 rounded-2xl border-2 ${colorClass} shadow-sm flex flex-col justify-between gap-2">
                <div>
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-white/80">${badge}</span>
                        <span class="text-[10px] font-mono text-slate-500">${cp.code}</span>
                    </div>
                    <h4 class="font-extrabold text-sm mt-2">${cp.name}</h4>
                    <p class="text-[11px] opacity-80">${campus?.name || '—'}</p>
                    <p class="text-[10px] font-mono opacity-70 mt-1">GPS: ${cp.lat}, ${cp.lng}</p>
                </div>
                <div class="flex items-center justify-between gap-2 mt-1">
                    <button onclick="window.focusGuardGoogleMap(${cp.lat}, ${cp.lng})" class="text-[11px] font-bold text-indigo-600 hover:underline cursor-pointer">🎯 Xem trên bản đồ</button>
                    <a href="${gmapsUrl}" target="_blank" class="text-[11px] font-bold underline inline-flex items-center gap-1">Mở Google Maps ↗</a>
                </div>
            </div>`;
    }).join('');
}

// ==========================================
// 8. GIÁM SÁT SMART CHECK-IN & DUYỆT TRỰC THAY
// ==========================================
function renderGuardCheckinMonitor() {
    const today = getTodayStr();
    const listEl = document.getElementById('sg-checkin-table-body');
    if (!listEl) return;

    const list = [...GuardState.checkins].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (list.length === 0) {
        listEl.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-slate-400 text-xs italic">Chưa có dữ liệu Smart Check-in.</td></tr>`;
        return;
    }

    listEl.innerHTML = list.map(c => {
        const statusMap = {
            'active': '<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 text-[10px] font-bold">Đang trực</span>',
            'pending_approval': '<span class="px-2 py-0.5 rounded-full bg-orange-100 text-orange-700 text-[10px] font-bold">Chờ duyệt trực thay</span>',
            'ended': '<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[10px] font-bold">Đã kết thúc</span>',
            'rejected': '<span class="px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 text-[10px] font-bold">Từ chối</span>'
        };
        return `
            <tr class="border-b border-slate-100 hover:bg-slate-50 text-xs">
                <td class="p-3 font-semibold">${c.date || today}</td>
                <td class="p-3 font-bold text-slate-800">${c.guardName} ${c.isSubstitute ? `<span class="text-[10px] text-orange-600 block">Thay cho: ${c.originalGuardName || '—'}</span>` : ''}</td>
                <td class="p-3">${c.campusName || '—'}</td>
                <td class="p-3">${c.shiftLabel || 'Ca 24H'}</td>
                <td class="p-3">${statusMap[c.status] || c.status}</td>
                <td class="p-3 text-right">
                    ${c.status === 'pending_approval' && isGuardManager() ? `
                        <button onclick="window.approveSubstituteCheckin('${c.id}', true)" class="px-2.5 py-1 bg-emerald-600 text-white rounded-lg text-[10px] font-bold mr-1">Duyệt</button>
                        <button onclick="window.approveSubstituteCheckin('${c.id}', false)" class="px-2.5 py-1 bg-rose-600 text-white rounded-lg text-[10px] font-bold">Từ chối</button>
                    ` : `<span class="text-[10px] text-slate-400">${formatTs(c.checkinAt)}</span>`}
                </td>
            </tr>`;
    }).join('');
}

window.approveSubstituteCheckin = async (checkinId, isApproved) => {
    try {
        const newStatus = isApproved ? 'active' : 'rejected';
        await updateDoc(doc(GuardState.db, 'guard_checkins', checkinId), {
            status: newStatus,
            approvedBy: GuardState.currentUserData?.fullName || 'Quản lý',
            approvedAt: serverTimestamp()
        });
        await addDoc(collection(GuardState.db, 'guard_audit_logs'), {
            action: isApproved ? 'APPROVE_SUBSTITUTE' : 'REJECT_SUBSTITUTE',
            checkinId,
            actor: GuardState.currentUserData?.fullName || 'Quản lý',
            timestamp: serverTimestamp()
        });
        window.showToast(isApproved ? 'Đã phê duyệt trực thay!' : 'Đã từ chối yêu cầu trực thay.', 'success');
    } catch (e) {
        window.showToast('Lỗi phê duyệt: ' + e.message, 'error');
    }
};

// ==========================================
// 9. QUẢN LÝ CA TRỰC 24H & ĐỊNH BIÊN
// ==========================================
window.shiftChangeDate = (delta) => {
    const picker = document.getElementById('sg-shift-date-picker');
    const cur = picker?.value ? new Date(picker.value) : new Date();
    cur.setDate(cur.getDate() + delta);
    if (picker) picker.value = cur.toISOString().split('T')[0];
    renderSmartGuardUI();
};

window.shiftSetToday = () => {
    const picker = document.getElementById('sg-shift-date-picker');
    if (picker) picker.value = getTodayStr();
    renderSmartGuardUI();
};

function renderGuardShifts() {
    const picker = document.getElementById('sg-shift-date-picker');
    if (picker && !picker.value) picker.value = getTodayStr();
    const targetDate = picker?.value || getTodayStr();

    const shiftsOnDate = GuardState.shifts.filter(s => s.date === targetDate);
    const hideOffDuty = document.getElementById('sg-hide-offduty')?.checked ?? true;
    const filtered = shiftsOnDate.filter(s => !hideOffDuty || s.status !== 'off_duty');

    const activeCheckins = GuardState.checkins.filter(c => c.date === targetDate && c.status === 'active').length;
    const handoverCount = GuardState.checkins.filter(c => c.date === targetDate && c.status === 'pending_approval').length;

    const shortages = GuardState.campuses.filter(c => {
        const assigned = shiftsOnDate.filter(s => s.campusId === c.id && s.status !== 'off_duty').length;
        return assigned < (c.quotaPerShift || 1);
    });

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
    setTxt('sg-shift-stat-assigned', filtered.length);
    setTxt('sg-shift-stat-date', `Ngày ${targetDate}`);
    setTxt('sg-shift-stat-active', activeCheckins);
    setTxt('sg-shift-stat-handover', handoverCount);
    setTxt('sg-shift-stat-shortage', shortages.length);

    const alertEl = document.getElementById('sg-shift-shortage-alert');
    if (alertEl) {
        if (shortages.length > 0) {
            alertEl.classList.remove('hidden');
            alertEl.innerHTML = `
                <p class="text-xs font-extrabold text-amber-400">⚠️ Cảnh báo điều phối cần xử lý (${shortages.length}):</p>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                    ${shortages.map(c => `
                        <div class="p-3 rounded-xl bg-amber-950/50 border border-amber-800/60 text-xs">
                            <p class="font-bold text-amber-300">Cơ sở chưa đủ lịch trực: ${c.name}</p>
                            <p class="text-[11px] text-amber-200/80 mt-0.5">Cần ${c.quotaPerShift || 1} bảo vệ nhưng chưa phân công đủ cho ngày ${targetDate}.</p>
                        </div>`).join('')}
                </div>`;
        } else {
            alertEl.classList.add('hidden');
        }
    }

    const listEl = document.getElementById('sg-shifts-table-body');
    if (!listEl) return;

    if (filtered.length === 0) {
        listEl.innerHTML = `<tr><td colspan="5" class="p-6 text-center text-slate-400 text-xs italic">Chưa có lịch phân công ca trực cho ngày ${targetDate}.</td></tr>`;
        return;
    }

    listEl.innerHTML = filtered.map(s => `
        <tr class="border-b border-slate-800 text-xs">
            <td class="p-3 font-semibold">${s.date}</td>
            <td class="p-3 font-bold text-white">${s.guardName}</td>
            <td class="p-3">${s.campusName}</td>
            <td class="p-3">${SHIFT_TYPES[s.shiftType]?.short || s.shiftType}</td>
            <td class="p-3">
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${s.status === 'off_duty' ? 'bg-slate-800 text-slate-400' : 'bg-emerald-500/20 text-emerald-300'}">
                    ${s.status === 'off_duty' ? 'Nghỉ ca' : 'Đang trực'}
                </span>
            </td>
        </tr>`).join('');
}

window.openAddShiftModal = () => {
    const campusSel = document.getElementById('sgShiftCampus');
    if (campusSel) {
        campusSel.innerHTML = GuardState.campuses.map(c => `<option value="${c.id}">${c.name} (Định biên: ${c.quotaPerShift || 1} BV/ca)</option>`).join('');
    }
    const guardSel = document.getElementById('sgShiftGuard');
    if (guardSel) {
        const guards = GuardState.users.filter(u => u.role === 'baove' || u.role === 'nhanvien');
        guardSel.innerHTML = guards.map(u => `<option value="${u.id}">${u.fullName || u.email}</option>`).join('');
    }
    document.getElementById('sgShiftDate').value = getTodayStr();
    document.getElementById('sgShiftModal')?.classList.remove('hidden');
};

window.saveShiftFromModal = async () => {
    const campusId = document.getElementById('sgShiftCampus').value;
    const guardId = document.getElementById('sgShiftGuard').value;
    const date = document.getElementById('sgShiftDate').value;
    const shiftType = document.getElementById('sgShiftType').value;
    const status = document.getElementById('sgShiftStatus').value;

    const campus = GuardState.campuses.find(c => c.id === campusId);
    const guard = GuardState.users.find(u => u.id === guardId);

    // Kiểm tra định biên quân số
    const existingCount = GuardState.shifts.filter(s => s.campusId === campusId && s.date === date && s.shiftType === shiftType && s.status !== 'off_duty').length;
    const quota = campus?.quotaPerShift || (campus?.isMain ? 2 : 1);
    if (status !== 'off_duty' && existingCount >= quota) {
        window.showToast(`Cảnh báo: ${campus?.name} đã đủ định biên (${quota} bảo vệ/ca)!`, 'warning');
    }

    await addDoc(collection(GuardState.db, 'guard_shifts'), {
        campusId,
        campusName: campus?.name || '',
        guardId,
        guardName: guard?.fullName || guard?.email || 'Bảo vệ',
        date,
        shiftType,
        status,
        createdAt: serverTimestamp()
    });
    document.getElementById('sgShiftModal')?.classList.add('hidden');
    window.showToast('Đã lưu phân công ca trực!', 'success');
};

// ==========================================
// 10. QUẢN LÝ CƠ SỞ, CHỐT QR/GPS & IN THẺ QR
// ==========================================
function renderGuardRoutes() {
    const el = document.getElementById('sg-routes-list');
    if (!el) return;
    if (GuardState.routes.length === 0) {
        el.innerHTML = `<div class="col-span-full p-8 text-center bg-[#0f172a] border border-slate-800 rounded-2xl text-slate-400 text-xs italic">Chưa có lộ trình tuần tra nào. Bấm "+ Tạo Lộ Trình Mới" để thiết lập tuyến dựa trên các điểm trên Maps.</div>`;
        return;
    }
    el.innerHTML = GuardState.routes.map(r => {
        const campus = GuardState.campuses.find(c => c.id === r.campusId);
        const cps = (r.checkpointIds || []).map(id => GuardState.checkpoints.find(c => c.id === id)).filter(Boolean);
        const waypoints = cps.map(c => `${c.lat},${c.lng}`).join('/');
        const gmapsDir = cps.length > 0 ? `https://www.google.com/maps/dir/${waypoints}` : '#';
        return `
            <div class="p-4 bg-[#0f172a] border border-slate-800 rounded-2xl space-y-2.5">
                <div class="flex justify-between items-start gap-2">
                    <div>
                        <h4 class="font-extrabold text-sm text-white">${r.name}</h4>
                        <p class="text-[11px] text-slate-400">${campus?.name || '—'} • Dự kiến: ${r.duration || '30 phút'}</p>
                    </div>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">${cps.length} điểm</span>
                </div>
                <div class="text-[11px] text-slate-300 space-y-1">
                    ${cps.map((c, idx) => `<div>${idx + 1}. ${c.name} <span class="text-slate-500 font-mono">(${c.code})</span></div>`).join('')}
                </div>
                ${cps.length > 0 ? `<a href="${gmapsDir}" target="_blank" class="inline-flex items-center gap-1 text-xs font-bold text-emerald-400 hover:underline pt-1">🗺️ Xem tuyến trên Google Maps ↗</a>` : ''}
            </div>`;
    }).join('');
}

window.openAddRouteModal = () => {
    const cSel = document.getElementById('sgRouteCampus');
    if (cSel) cSel.innerHTML = GuardState.campuses.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
    const box = document.getElementById('sgRouteCheckpointsBox');
    if (box) {
        box.innerHTML = GuardState.checkpoints.length === 0
            ? `<p class="text-xs text-slate-400 italic p-2">Chưa có điểm tuần tra nào. Hãy thêm Điểm tuần tra & QR trước.</p>`
            : GuardState.checkpoints.map(cp => `
                <label class="flex items-center gap-2 p-1.5 hover:bg-slate-50 rounded-lg text-xs cursor-pointer">
                    <input type="checkbox" value="${cp.id}" class="sg-route-cp-chk">
                    <span>${cp.name} (${cp.code})</span>
                </label>`).join('');
    }
    document.getElementById('sgRouteModal')?.classList.remove('hidden');
};

window.saveRouteFromModal = async () => {
    const campusId = document.getElementById('sgRouteCampus').value;
    const name = document.getElementById('sgRouteName').value.trim();
    const duration = document.getElementById('sgRouteDuration').value.trim();
    const checkpointIds = Array.from(document.querySelectorAll('.sg-route-cp-chk:checked')).map(el => el.value);
    if (!name || checkpointIds.length === 0) {
        window.showToast('Vui lòng nhập tên lộ trình và chọn ít nhất 1 điểm tuần tra!', 'warning');
        return;
    }
    await addDoc(collection(GuardState.db, 'guard_routes'), {
        campusId, name, duration, checkpointIds, createdAt: serverTimestamp()
    });
    document.getElementById('sgRouteModal')?.classList.add('hidden');
    window.showToast('Đã lưu lộ trình tuần tra mới!', 'success');
};

function renderGuardCampusesAndCheckpoints() {
    const filterSel = document.getElementById('sg-cp-campus-filter');
    if (filterSel && filterSel.options.length <= 1) {
        GuardState.campuses.forEach(c => {
            const opt = document.createElement('option');
            opt.value = c.id;
            opt.textContent = c.name;
            filterSel.appendChild(opt);
        });
    }
    const campusFilter = filterSel?.value || 'all';
    const filteredCps = GuardState.checkpoints.filter(cp => campusFilter === 'all' || cp.campusId === campusFilter);

    const countEl = document.getElementById('sg-cp-total-count');
    if (countEl) countEl.innerText = filteredCps.length;

    const tbody = document.getElementById('sg-checkpoints-table-body');
    if (!tbody) return;
    if (filteredCps.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400 text-xs">Chưa có điểm tuần tra nào. Hãy bấm <strong>+ Thêm Điểm Tuần Tra Mới</strong> để tạo điểm GPS & mã QR thật.</td></tr>`;
        return;
    }
    tbody.innerHTML = filteredCps.map(cp => {
        const campus = GuardState.campuses.find(c => c.id === cp.campusId);
        return `
            <tr class="border-b border-slate-800 text-xs">
                <td class="p-3 font-mono text-emerald-400 font-bold">${cp.code}</td>
                <td class="p-3"><p class="font-bold text-white">${cp.name}</p><p class="text-[11px] text-slate-400">${campus?.name || '—'}</p></td>
                <td class="p-3 font-mono text-[11px] text-slate-300">${cp.lat}, ${cp.lng}</td>
                <td class="p-3 text-slate-300">≤ 20m</td>
                <td class="p-3"><span class="px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 text-[10px] font-bold">QR + GPS</span></td>
                <td class="p-3"><span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">Hoạt động</span></td>
                <td class="p-3 text-right">
                    <button onclick="window.printQrCard('${cp.code}', 'CHỐT: ${cp.name}')" class="px-2.5 py-1 bg-emerald-500/20 text-emerald-300 rounded-lg text-[10px] font-bold cursor-pointer">🖨️ In QR</button>
                </td>
            </tr>`;
    }).join('');
}

window.openAddCampusModal = () => {
    document.getElementById('sgCampusCode').value = `CS${GuardState.campuses.length + 1}`;
    document.getElementById('sgCampusModal')?.classList.remove('hidden');
};

window.saveCampusFromModal = async () => {
    const name = document.getElementById('sgCampusName').value.trim();
    const code = document.getElementById('sgCampusCode').value.trim();
    const quotaPerShift = parseInt(document.getElementById('sgCampusQuota').value || '1', 10);
    const address = document.getElementById('sgCampusAddress').value.trim();
    if (!name || !code) {
        window.showToast('Vui lòng nhập tên và mã cơ sở!', 'warning');
        return;
    }
    await addDoc(collection(GuardState.db, 'guard_campuses'), {
        name, code, quotaPerShift, address, isMain: false, lat: 10.7326, lng: 106.6789, createdAt: serverTimestamp()
    });
    document.getElementById('sgCampusModal')?.classList.add('hidden');
    window.showToast('Đã thêm cơ sở mới thành công!', 'success');
};

window.updateCpSummaryPreview = () => {
    const cSel = document.getElementById('sgCpCampus');
    const aSel = document.getElementById('sgCpArea');
    const prev = document.getElementById('sgCpSummaryPreview');
    if (prev && cSel && aSel) {
        const cName = cSel.options[cSel.selectedIndex]?.text || '';
        prev.innerText = `${cName} • ${aSel.value}`;
    }
};

window.getMyCurrentGpsForCp = () => {
    if (!navigator.geolocation) {
        window.showToast('Thiết bị không hỗ trợ GPS!', 'error');
        return;
    }
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            document.getElementById('sgCpLat').value = pos.coords.latitude.toFixed(6);
            document.getElementById('sgCpLng').value = pos.coords.longitude.toFixed(6);
            window.showToast('Đã lấy tọa độ GPS thực tế!', 'success');
        },
        (err) => window.showToast('Không lấy được GPS: ' + err.message, 'error'),
        { enableHighAccuracy: true, timeout: 10000 }
    );
};

window.saveCheckpointFromModal = async () => {
    const campusId = document.getElementById('sgCpCampus').value;
    const name = document.getElementById('sgCpName').value.trim();
    const code = document.getElementById('sgCpCode').value.trim();
    const floor = document.getElementById('sgCpFloor')?.value || '';
    const area = document.getElementById('sgCpArea')?.value || '';
    const note = document.getElementById('sgCpNote')?.value.trim() || '';
    const radius = parseInt(document.getElementById('sgCpRadius')?.value || '30', 10);
    const maxError = parseInt(document.getElementById('sgCpMaxError')?.value || '40', 10);
    const checklist = document.getElementById('sgCpChecklist')?.value || '';
    const lat = parseFloat(document.getElementById('sgCpLat').value);
    const lng = parseFloat(document.getElementById('sgCpLng').value);
    if (!name || !code || isNaN(lat) || isNaN(lng)) {
        window.showToast('Vui lòng nhập đầy đủ tên, mã chốt và tọa độ GPS!', 'warning');
        return;
    }
    await addDoc(collection(GuardState.db, 'guard_checkpoints'), {
        campusId, name, code, floor, area, note, radius, maxError, checklist, lat, lng, createdAt: serverTimestamp()
    });
    document.getElementById('sgCheckpointModal')?.classList.add('hidden');
    window.showToast('Đã lưu điểm tuần tra mới!', 'success');
};

window.openAddCheckpointModal = () => {
    const sel = document.getElementById('sgCpCampus');
    if (sel) sel.innerHTML = GuardState.campuses.map(c => `<option value="${c.id}">${c.name}</option>`).join('');
    document.getElementById('sgCpCode').value = `NSG-PT-${String(301 + GuardState.checkpoints.length)}`;
    window.updateCpSummaryPreview();
    document.getElementById('sgCheckpointModal')?.classList.remove('hidden');
};

window.printQrCard = (qrText, label) => {
    const win = window.open('', '_blank', 'width=420,height=520');
    const qrUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&data=${encodeURIComponent(qrText)}`;
    win.document.write(`
        <html><body style="font-family:sans-serif;text-align:center;padding:30px;">
            <h2 style="margin-bottom:6px;">NSG SMART FACILITY</h2>
            <p style="font-weight:bold;color:#1e293b;">${label}</p>
            <img src="${qrUrl}" style="margin:20px auto;border:2px solid #cbd5e1;padding:10px;border-radius:12px;" />
            <p style="font-family:monospace;font-size:14px;background:#f1f5f9;padding:8px;border-radius:8px;">${qrText}</p>
            <script>window.onload = () => window.print();</script>
        </body></html>`);
};

// ==========================================
// 11. CAMERA QR SCANNER + GPS <= 20M + SOS
// ==========================================
window.openGuardScanner = async (mode) => {
    GuardState.scanMode = mode; // 'checkin' | 'patrol'
    const modal = document.getElementById('sgScannerModal');
    const title = document.getElementById('sgScannerTitle');
    const gpsInfo = document.getElementById('sgScannerGps');
    if (title) title.innerText = mode === 'checkin' ? 'Quét QR Nhận Ca (Smart Check-in)' : 'Quét QR Tuần Tra (Bán kính ≤ 20m)';
    modal?.classList.remove('hidden');

    // Bắt buộc GPS
    if (!navigator.geolocation) {
        if (gpsInfo) gpsInfo.innerText = '❌ Thiết bị không hỗ trợ GPS!';
        return;
    }
    navigator.geolocation.getCurrentPosition(
        (pos) => {
            GuardState.currentPosition = { lat: pos.coords.latitude, lng: pos.coords.longitude };
            if (gpsInfo) gpsInfo.innerText = `📍 GPS sẵn sàng: ${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}`;
        },
        (err) => {
            if (gpsInfo) gpsInfo.innerText = `❌ Vui lòng cấp quyền GPS để tiếp tục (${err.message})`;
        },
        { enableHighAccuracy: true, timeout: 10000 }
    );

    // Bắt buộc Camera trực tiếp (không cho tải ảnh từ thư viện)
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        GuardState.cameraStream = stream;
        const video = document.getElementById('sgScannerVideo');
        if (video) video.srcObject = stream;
    } catch (e) {
        window.showToast('Không thể mở Camera! Vui lòng cấp quyền Camera.', 'error');
    }
};

window.closeGuardScanner = () => {
    if (GuardState.cameraStream) {
        GuardState.cameraStream.getTracks().forEach(t => t.stop());
        GuardState.cameraStream = null;
    }
    document.getElementById('sgScannerModal')?.classList.add('hidden');
};

window.submitScannedQrCode = async () => {
    const code = document.getElementById('sgScannerCodeInput')?.value.trim();
    if (!code) {
        window.showToast('Vui lòng quét hoặc nhập mã QR tại chốt!', 'warning');
        return;
    }
    if (!GuardState.currentPosition) {
        window.showToast('Chưa lấy được tọa độ GPS! Vui lòng bật định vị.', 'error');
        return;
    }

    const uid = GuardState.auth?.currentUser?.uid || GuardState.currentUserData?.uid;
    const guardName = GuardState.currentUserData?.fullName || 'Bảo vệ';
    const today = getTodayStr();

    if (GuardState.scanMode === 'checkin') {
        const campusCode = code.replace('NSG-CI:', '').trim();
        const campus = GuardState.campuses.find(c => c.code === campusCode || c.id === code);
        if (!campus) {
            window.showToast('Mã QR Check-in không hợp lệ!', 'error');
            return;
        }
        const myShift = GuardState.shifts.find(s => s.guardId === uid && s.date === today && s.campusId === campus.id);
        const isSubstitute = !myShift;
        let originalGuardName = '';
        let reason = '';
        if (isSubstitute) {
            reason = prompt('Bạn đang nhận ca khác lịch phân công (trực thay/đột xuất). Nhập lý do:');
            if (!reason) return;
            const scheduled = GuardState.shifts.find(s => s.date === today && s.campusId === campus.id);
            originalGuardName = scheduled?.guardName || 'Chưa phân công';
        }
        await addDoc(collection(GuardState.db, 'guard_checkins'), {
            guardId: uid,
            guardName,
            campusId: campus.id,
            campusName: campus.name,
            date: today,
            shiftLabel: myShift ? (SHIFT_TYPES[myShift.shiftType]?.short || 'Ca 24H') : 'Trực thay / Đột xuất',
            isSubstitute,
            originalGuardName,
            reason,
            status: isSubstitute ? 'pending_approval' : 'active',
            lat: GuardState.currentPosition.lat,
            lng: GuardState.currentPosition.lng,
            checkinAt: serverTimestamp()
        });
        window.closeGuardScanner();
        window.showToast(isSubstitute ? 'Đã gửi yêu cầu trực thay chờ duyệt!' : 'Nhận ca thành công!', 'success');
    } else {
        // Tuần tra QR + Khóa bán kính 20m
        const cp = GuardState.checkpoints.find(c => c.code === code);
        if (!cp) {
            window.showToast('Mã chốt tuần tra không tồn tại!', 'error');
            return;
        }
        const dist = getDistanceMeters(GuardState.currentPosition.lat, GuardState.currentPosition.lng, cp.lat, cp.lng);
        if (dist > 20) {
            window.showToast(`Từ chối quét! Bạn đang cách chốt ${dist}m (yêu cầu ≤ 20m).`, 'error');
            return;
        }
        const activeCheckin = GuardState.checkins.find(c => c.guardId === uid && c.date === today && c.status === 'active');
        if (!activeCheckin) {
            window.showToast('Bạn phải hoàn thành QR Check-in nhận ca trước khi tuần tra!', 'warning');
            return;
        }
        await addDoc(collection(GuardState.db, 'guard_patrols'), {
            guardId: uid,
            guardName,
            checkpointId: cp.id,
            checkpointName: cp.name,
            campusId: cp.campusId,
            date: today,
            shiftType: activeCheckin.shiftLabel || 'Ca 24H',
            distanceMeters: dist,
            lat: GuardState.currentPosition.lat,
            lng: GuardState.currentPosition.lng,
            scannedAt: serverTimestamp()
        });
        window.closeGuardScanner();
        window.showToast(`Tuần tra thành công (${dist}m)!`, 'success');
    }
};

window.endMyGuardShift = async () => {
    const uid = GuardState.auth?.currentUser?.uid || GuardState.currentUserData?.uid;
    const today = getTodayStr();
    const myCheckin = GuardState.checkins.find(c => c.guardId === uid && c.date === today && c.status !== 'ended');
    if (!myCheckin) {
        window.showToast('Không có phiên trực nào đang mở!', 'warning');
        return;
    }
    try {
        const ref = doc(GuardState.db, 'guard_checkins', myCheckin.id);
        await runTransaction(GuardState.db, async (transaction) => {
            const snap = await transaction.get(ref);
            if (!snap.exists()) throw new Error('Phiên trực không tồn tại!');
            if (snap.data().status === 'ended') throw new Error('Phiên trực này đã được kết thúc trước đó!');
            transaction.update(ref, {
                status: 'ended',
                endedAt: serverTimestamp()
            });
        });
        window.showToast('Đã kết thúc ca trực!', 'success');
    } catch (e) {
        window.showToast(e.message || 'Lỗi kết thúc ca!', 'error');
    }
};

// SOS Khẩn cấp
window.openGuardSosModal = () => document.getElementById('sgSosModal')?.classList.remove('hidden');
window.submitGuardSos = async () => {
    const title = document.getElementById('sgSosTitle').value.trim();
    const priority = document.getElementById('sgSosPriority').value;
    if (!title) {
        window.showToast('Vui lòng mô tả sự cố khẩn cấp!', 'warning');
        return;
    }
    navigator.geolocation?.getCurrentPosition(async (pos) => {
        await addDoc(collection(GuardState.db, 'guard_sos'), {
            title,
            priority,
            guardName: GuardState.currentUserData?.fullName || 'Bảo vệ',
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            status: 'open',
            createdAt: serverTimestamp()
        });
        document.getElementById('sgSosModal')?.classList.add('hidden');
        window.showToast('🚨 Đã gửi tín hiệu SOS khẩn cấp!', 'success');
    }, async () => {
        await addDoc(collection(GuardState.db, 'guard_sos'), {
            title,
            priority,
            guardName: GuardState.currentUserData?.fullName || 'Bảo vệ',
            status: 'open',
            createdAt: serverTimestamp()
        });
        document.getElementById('sgSosModal')?.classList.add('hidden');
        window.showToast('🚨 Đã gửi tín hiệu SOS!', 'success');
    });
};

function renderGuardSosList() {
    const el = document.getElementById('sg-sos-list');
    if (!el) return;
    el.innerHTML = GuardState.sosList.length === 0
        ? `<p class="text-xs text-slate-400 italic">Không có cảnh báo SOS nào.</p>`
        : GuardState.sosList.map(s => `
            <div class="p-4 bg-white rounded-2xl border border-rose-200 flex items-center justify-between gap-3">
                <div>
                    <span class="text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700">${s.priority}</span>
                    <h4 class="font-bold text-sm text-slate-800 mt-1">${s.title}</h4>
                    <p class="text-xs text-slate-500">Người báo: ${s.guardName} • ${formatTs(s.createdAt)}</p>
                </div>
                ${s.status === 'open' && isGuardManager() ? `<button onclick="window.resolveGuardSos('${s.id}')" class="px-3 py-1.5 bg-emerald-600 text-white text-xs font-bold rounded-xl">Đã xử lý</button>` : `<span class="text-xs font-bold text-emerald-600">✓ Đã xử lý</span>`}
            </div>`).join('');
}

window.resolveGuardSos = async (id) => {
    await updateDoc(doc(GuardState.db, 'guard_sos', id), { status: 'resolved', resolvedAt: serverTimestamp() });
    window.showToast('Đã đánh dấu xử lý xong sự cố SOS!', 'success');
};

// ==========================================
// 12. NHẬT KÝ, BÁO CÁO THÁNG & XUẤT EXCEL (.xlsx)
// ==========================================
function renderGuardPatrolLogs() {
    const tbody = document.getElementById('sg-patrol-logs-body');
    if (!tbody) return;
    tbody.innerHTML = GuardState.patrols.length === 0
        ? `<tr><td colspan="5" class="p-6 text-center text-slate-400 text-xs italic">Chưa có lượt tuần tra nào.</td></tr>`
        : GuardState.patrols.map(p => `
            <tr class="border-b border-slate-100 text-xs">
                <td class="p-3 font-semibold">${formatTs(p.scannedAt)}</td>
                <td class="p-3 font-bold">${p.guardName}</td>
                <td class="p-3">${p.checkpointName}</td>
                <td class="p-3">${p.shiftType || 'Ca 24H'}</td>
                <td class="p-3 font-mono text-[11px]">${p.distanceMeters ?? 0}m (${p.lat?.toFixed(4)}, ${p.lng?.toFixed(4)})</td>
            </tr>`).join('');
}

function renderGuardMonthlyReport() {
    const tbody = document.getElementById('sg-monthly-report-body');
    if (!tbody) return;
    const guards = {};
    GuardState.checkins.forEach(c => {
        if (!guards[c.guardName]) guards[c.guardName] = { shifts: 0, patrols: 0 };
        guards[c.guardName].shifts += 1;
    });
    GuardState.patrols.forEach(p => {
        if (!guards[p.guardName]) guards[p.guardName] = { shifts: 0, patrols: 0 };
        guards[p.guardName].patrols += 1;
    });
    const rows = Object.entries(guards);
    tbody.innerHTML = rows.length === 0
        ? `<tr><td colspan="3" class="p-6 text-center text-slate-400 text-xs italic">Chưa có dữ liệu báo cáo tháng.</td></tr>`
        : rows.map(([name, st]) => `
            <tr class="border-b border-slate-100 text-xs">
                <td class="p-3 font-bold">${name}</td>
                <td class="p-3">${st.shifts}</td>
                <td class="p-3">${st.patrols}</td>
            </tr>`).join('');
}

window.exportSmartGuardExcel = () => {
    if (typeof XLSX === 'undefined') {
        window.showToast('Thư viện xuất Excel chưa sẵn sàng!', 'error');
        return;
    }
    const wb = XLSX.utils.book_new();
    const wsPatrols = XLSX.utils.json_to_sheet(GuardState.patrols.map(p => ({
        'Ngày': p.date,
        'Bảo vệ': p.guardName,
        'Chốt': p.checkpointName,
        'Ca': p.shiftType,
        'Khoảng cách (m)': p.distanceMeters
    })));
    const wsCheckins = XLSX.utils.json_to_sheet(GuardState.checkins.map(c => ({
        'Ngày': c.date,
        'Bảo vệ': c.guardName,
        'Cơ sở': c.campusName,
        'Trực thay': c.isSubstitute ? 'Có' : 'Không',
        'Trạng thái': c.status
    })));
    XLSX.utils.book_append_sheet(wb, wsPatrols, 'NhatKyTuanTra');
    XLSX.utils.book_append_sheet(wb, wsCheckins, 'SmartCheckIn');
    XLSX.writeFile(wb, `NSG_SmartGuard_BaoCao_${getTodayStr()}.xlsx`);
    window.showToast('Đã xuất file Excel thành công!', 'success');
};
