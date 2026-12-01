/* 
  ORDERS MANAGER MODULE
  Manages order tracking, inline edits, history, windows, and exports
*/

import { 
    db, collection, addDoc, getDocs, getDoc, doc, 
    updateDoc, deleteDoc, query, where, orderBy, onSnapshot, 
    serverTimestamp, limit, startAfter, setDoc, runTransaction, Timestamp 
} from "./firebase-service.js";
import { formatDate, sanitizeNumber } from "./utils.js";
import { checkPermission } from "./auth-service.js";
import { showToast, navigateTo } from "./ui-service.js";
import { printOrderVoucher } from "./pdf-service.js";
import {
    escapeHtml, escapeJsStr, parseCurrencyNumber, formatCurrencyVND,
    toLocalYMD, isCompletedOnTimeLocal, toEpochMs, safeSetRichHTML
} from "./security-utils.js";

// Set globals for legacy support
window.db = db;
window.printOrderVoucher = printOrderVoucher;
window.formatCurrency = (val) => formatCurrencyVND(val, true);
window.sanitizeNumber = sanitizeNumber;

// Helper: pick Creative / Design / Media staff with safe fallback to all active staff so dropdowns are never empty
function getCreativeAssignableStaff(allUsers) {
    const valid = [...(allUsers || [])]
        .filter(u => u && u.name && u.status !== 'inactive')
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
    const creativeKeywords = ['creative', 'thiết kế', 'design', 'marketing', 'sản xuất', 'media', 'studio'];
    const matched = valid.filter(u => {
        const d = String(u.dept || u.department || '').toLowerCase();
        return creativeKeywords.some(k => d.includes(k));
    });
    return matched.length > 0 ? matched : valid;
}

// Load and Sync Roles for Permission Management (normalize keys to lowercase too)
window.appRoles = {};
const qRoles = query(collection(db, "system_roles"));
onSnapshot(qRoles, (snap) => {
    const roles = {};
    snap.forEach(docSnap => {
        const data = docSnap.data();
        roles[docSnap.id] = data;
        roles[docSnap.id.toLowerCase()] = data;
    });
    window.appRoles = roles;
    if (typeof window.refreshPermissionUI === 'function') window.refreshPermissionUI();
}, (err) => console.warn("Roles sync warning:", err));

// Helper: đồng bộ nội dung chế độ Toàn màn hình về khung soạn thảo gốc trước khi lưu
function _syncFullscreenEditorBack(editorId) {
    const overlay = document.getElementById('editorFullscreenOverlay');
    if (!overlay) return;
    const fsEditor = overlay.querySelector('.fs-editor');
    const original = window._fsOriginalEditor;
    if (fsEditor && original && original.id === editorId) {
        original.innerHTML = fsEditor.innerHTML;
    }
}

// Helper: dung lượng chuỗi (KB, làm tròn lên)
function _contentSizeKB(str) {
    return Math.ceil(new Blob([String(str || '')]).size / 1024);
}

// Helper: rút gọn ảnh base64 quá lớn trong bản ghi lịch sử để không vượt giới hạn 1MB của Firestore
function _truncateBase64ForHistory(val) {
    if (typeof val !== 'string') return val;
    return val.replace(/(data:image\/[a-z0-9.+-]+;base64,)[A-Za-z0-9+/=\s]+/gi, '$1TRUNCATED');
}

// Middleware: Cập nhật đơn hàng kèm lưu lịch sử thay đổi (order_history)
// LƯU Ý: lỗi ghi đơn hàng chính (updateDoc) được ném ra ngoài để nơi gọi giữ nguyên hộp thoại và báo lỗi thật.
window.updateOrderWithHistory = async function(orderId, updateData) {
    if (!db) throw new Error('Không thể kết nối cơ sở dữ liệu.');
    if (!orderId) throw new Error('Thiếu mã định danh đơn hàng.');
    const orderRef = doc(db, "orders", orderId);
    const snap = await getDoc(orderRef);
    if (!snap.exists()) throw new Error('Không tìm thấy đơn hàng (có thể đã bị xóa).');
    const oldData = snap.data();
    const userName = localStorage.getItem('nevo_user_name') || localStorage.getItem('nevo_user') || 'Hệ thống';
    const changes = {};
    const skipFields = ['updatedAt', 'lastUpdatedBy'];
    const fieldLabels = {
        'status': 'Trạng thái', 'title': 'Tiêu đề', 'requester': 'Người yêu cầu',
        'department': 'Phòng ban', 'content': 'Nội dung', 'deadline': 'Hạn chót',
        'deployDate': 'Ngày triển khai', 'category': 'Hạng mục', 'stylist': 'Stylist',
        'assignedVideo': 'Video Editor', 'assignedPhoto': 'Photographer', 'assignedDesign': 'Designer',
        'costs': 'Chi phí chi tiết', 'totalCost': 'Tổng chi phí', 'note': 'Ghi chú'
    };
    for (const key in updateData) {
        if (skipFields.includes(key)) continue;
        if (JSON.stringify(oldData[key]) !== JSON.stringify(updateData[key])) {
            changes[key] = {
                label: fieldLabels[key] || key,
                old_value: (oldData[key] === undefined || oldData[key] === null) ? 'Trống' : oldData[key],
                new_value: (updateData[key] === undefined || updateData[key] === null) ? 'Trống' : updateData[key]
            };
        }
    }
    // Auto-stamp SLA stage transitions when status changes
    const finalPayload = { ...updateData };
    if (updateData.status && updateData.status !== oldData.status) {
        finalPayload.stageTimestamps = {
            ...(oldData.stageTimestamps || {}),
            [updateData.status]: new Date().toISOString()
        };
        if (updateData.status === 'Hoàn thành') {
            finalPayload.completedAt = finalPayload.completedAt || new Date().toISOString();
        }
    }

    // Thực hiện cập nhật (KHÔNG nuốt lỗi)
    await updateDoc(orderRef, {
        ...finalPayload,
        updatedAt: serverTimestamp(),
        lastUpdatedBy: userName
    });

    // Các tác vụ phụ: lỗi ở đây không làm hỏng việc lưu đơn hàng chính
    try {
        if (updateData.status === 'Hoàn thành' && oldData.status !== 'Hoàn thành' && typeof window.syncCompletedOrderToProducts === 'function') {
            window.syncCompletedOrderToProducts({ id: orderId, ...oldData, ...finalPayload }, finalPayload.deliverableUrl || oldData.deliverableUrl || '');
        }
        if (updateData.status && updateData.status !== oldData.status && typeof window.createAppNotification === 'function') {
            window.createAppNotification({
                title: `Đơn #${oldData.code || ''} chuyển sang "${updateData.status}"`,
                body: oldData.title || '',
                type: updateData.status === 'Hoàn thành' ? 'approved' : 'info',
                orderId,
                orderCode: oldData.code || '',
                recipientName: oldData.requester || '',
                webhookEvent: 'order_status'
            });
        }
    } catch (sideErr) { console.warn('Order side-effect warning:', sideErr); }

    // Nếu có thay đổi thực sự, lưu vào order_history
    try {
        const changeKeys = Object.keys(changes);
        if (changeKeys.length > 0) {
            let historyChanges = changes;
            let contentTruncated = false;
            if (new Blob([JSON.stringify(changes)]).size > 700 * 1024) {
                historyChanges = {};
                changeKeys.forEach(k => {
                    historyChanges[k] = {
                        ...changes[k],
                        old_value: _truncateBase64ForHistory(changes[k].old_value),
                        new_value: _truncateBase64ForHistory(changes[k].new_value)
                    };
                });
                contentTruncated = true;
            }
            const historyDoc = {
                orderId: orderId,
                orderCode: oldData.code || 'N/A',
                operator: userName,
                timestamp: serverTimestamp(),
                changes: historyChanges
            };
            if (contentTruncated) historyDoc.contentTruncated = true;
            await addDoc(collection(db, "order_history"), historyDoc);
            if (window.logActivity) {
                window.logActivity('update', `Sửa đơn ${oldData.code}`, `Thay đổi ${changeKeys.length} trường`, orderId, oldData.code);
            }
        }
    } catch (histErr) { console.warn('Order History Error:', histErr); }
};

window.openHistoryDrawer = async function(orderId, orderCode) {
    const drawer = document.getElementById('historyDrawer');
    const overlay = document.getElementById('historyDrawerOverlay');
    const content = document.getElementById('historyDrawerContent');
    const timeline = document.getElementById('historyTimeline');
    const title = document.getElementById('historyDrawerTitle');
    
    title.textContent = `Lịch sử: ${orderCode}`;
    timeline.innerHTML = `
        <div class="flex flex-col items-center justify-center py-20 text-slate-400">
            <div class="relative">
                <span class="material-symbols-outlined text-[48px] animate-spin text-primary/20">progress_activity</span>
                <span class="material-symbols-outlined text-[24px] absolute inset-0 flex items-center justify-center text-primary">history</span>
            </div>
            <p class="text-sm font-bold mt-4 tracking-wide text-slate-500">ĐANG TRUY XUẤT DỮ LIỆU...</p>
        </div>`;
    
    drawer.classList.remove('hidden');
    setTimeout(() => {
        overlay.classList.replace('opacity-0', 'opacity-100');
        content.classList.replace('translate-x-full', 'translate-x-0');
    }, 10);
    
    try {
        const historyRef = collection(db, "order_history");
        const q = query(historyRef, where("orderId", "==", orderId));
        const snap = await getDocs(q);
        
        if (snap.empty) {
            timeline.innerHTML = `
                <div class="flex flex-col items-center justify-center py-20 text-slate-300">
                    <span class="material-symbols-outlined text-[64px] mb-4 opacity-20">history_off</span>
                    <p class="text-sm font-bold uppercase tracking-widest">Chưa có dữ liệu lịch sử</p>
                </div>`;
            return;
        }
        
        // Chuyển dữ liệu sang mảng và sắp xếp thủ công (Mới nhất lên đầu)
        const historyData = [];
        snap.forEach(doc => historyData.push({ id: doc.id, ...doc.data() }));
        historyData.sort((a, b) => {
            const timeA = a.timestamp?.seconds || new Date(a.timestamp).getTime();
            const timeB = b.timestamp?.seconds || new Date(b.timestamp).getTime();
            return timeB - timeA;
        });
        // Lưu trữ lịch sử hiện tại để truy xuất khi khôi phục
        window.lastFetchedHistory = historyData;

        let html = '';
        historyData.forEach((h, index) => {
            const time = h.timestamp?.toDate ? h.timestamp.toDate() : new Date(h.timestamp);
            const timeStr = time.toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
            const dateStr = time.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
            
            let changesHtml = '';
            Object.keys(h.changes || {}).forEach(key => {
                const c = h.changes[key];
                const oldText = typeof c.old_value === 'object' ? JSON.stringify(c.old_value) : String(c.old_value ?? 'Trống');
                const newText = typeof c.new_value === 'object' ? JSON.stringify(c.new_value) : String(c.new_value ?? 'Trống');
                changesHtml += `
                    <div class="mt-3 p-3 bg-white rounded-xl border border-slate-100 shadow-sm transition-all hover:border-primary/20">
                        <div class="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2 flex items-center gap-1.5">
                            <span class="w-1.5 h-1.5 rounded-full bg-primary/40"></span> ${escapeHtml(c.label || key)}
                        </div>
                        <div class="flex items-center gap-3">
                            <div class="flex-1 min-w-0">
                                <div class="text-[11px] text-slate-400 font-medium truncate italic line-through decoration-slate-300">${escapeHtml(oldText)}</div>
                                <div class="text-[12px] text-slate-700 font-bold truncate mt-0.5">${escapeHtml(newText)}</div>
                            </div>
                        </div>
                    </div>
                `;
            });
            
            const operatorSafe = escapeHtml(h.operator || 'Hệ thống');
            html += `
                <div class="relative pl-10 pb-10 group/item">
                    <!-- Timeline Line -->
                    <div class="absolute left-[11px] top-0 bottom-0 w-0.5 bg-slate-200 group-last/item:bg-transparent"></div>
                    
                    <!-- Timeline Point -->
                    <div class="absolute left-0 top-0 w-6 h-6 rounded-full bg-white border-4 border-slate-200 shadow-sm z-10 transition-all group-hover/item:border-primary group-hover/item:scale-110 flex items-center justify-center">
                        <div class="w-1.5 h-1.5 rounded-full bg-slate-300 group-hover/item:bg-primary"></div>
                    </div>

                    <div class="flex flex-col">
                        <div class="flex items-center gap-2 mb-2">
                            <span class="text-[10px] font-black bg-primary text-white px-2 py-0.5 rounded shadow-sm">${escapeHtml(timeStr)}</span>
                            <span class="text-[10px] font-bold text-slate-400">${escapeHtml(dateStr)}</span>
                        </div>
                        
                        <div class="bg-white/80 backdrop-blur-sm rounded-2xl p-5 border border-slate-200 shadow-sm transition-all group-hover/item:shadow-lg group-hover/item:border-primary/20 group-hover/item:-translate-y-1">
                            <div class="flex items-center justify-between mb-3">
                                <div class="flex items-center gap-2">
                                    <div class="w-8 h-8 rounded-full bg-gradient-to-br from-slate-100 to-slate-200 flex items-center justify-center text-slate-600 font-black text-[10px] shadow-inner">${escapeHtml((h.operator || 'HT').substring(0,2).toUpperCase())}</div>
                                    <div>
                                        <div class="text-[13px] font-black text-slate-800">${operatorSafe}</div>
                                        <div class="text-[10px] font-bold text-primary/70 uppercase tracking-tighter">Cập nhật hệ thống</div>
                                    </div>
                                </div>
                                <!-- Nút Khôi phục -->
                                <button onclick="window.confirmRestoreOrder('${escapeJsStr(orderId)}', '${escapeJsStr(h.id)}', '${escapeJsStr(timeStr + ' ' + dateStr)}')" 
                                        class="flex items-center gap-1.5 px-3 py-1.5 bg-slate-50 hover:bg-rose-50 text-slate-400 hover:text-rose-600 rounded-xl transition-all active:scale-95 group/btn border border-slate-100 hover:border-rose-100" 
                                        title="Khôi phục về trước thời điểm này">
                                    <span class="text-[10px] font-bold uppercase tracking-widest hidden group-hover/btn:block">Khôi phục</span>
                                    <span class="material-symbols-outlined text-[18px] group-hover/btn:rotate-[-45deg] transition-transform">undo</span>
                                </button>
                            </div>
                            
                            <div class="space-y-1">
                                ${changesHtml}
                            </div>
                        </div>
                    </div>
                </div>
            `;
        });
        timeline.innerHTML = html;
    } catch (err) {
        console.error("Lỗi tải lịch sử:", err);
        timeline.innerHTML = `
            <div class="text-center py-10">
                <div class="text-red-500 font-bold uppercase tracking-widest text-xs mb-2">KHÔNG THỂ TẢI DỮ LIỆU LỊCH SỬ.</div>
                <div class="text-[10px] text-slate-400 bg-red-50 p-3 rounded-lg border border-red-100 break-words font-mono">${err.message}</div>
            </div>`;
    }
};

window.confirmRestoreOrder = function(orderId, historyId, timeLabel) {
    const isConfirmed = confirm(`BÁO CÁO SẾP:\n\nAnh có chắc chắn muốn khôi phục đơn hàng về trạng thái lúc [${timeLabel}] không?\n\nHệ thống sẽ sử dụng các giá trị cũ từ bản ghi này để ghi đè lên dữ liệu hiện tại.`);
    
    if (isConfirmed) {
        window.applyRestoreOrder(orderId, historyId, timeLabel);
    }
};

window.applyRestoreOrder = async function(orderId, historyId, timeLabel) {
    try {
        showToast('Đang truy xuất bản ghi lịch sử...', 'info');
        
        // Lấy bản ghi lịch sử theo ID
        const historySnap = await getDoc(doc(db, "order_history", historyId));
        if (!historySnap.exists()) throw new Error("Không tìm thấy bản ghi lịch sử.");
        const historyItem = historySnap.data();

        showToast('Đang khôi phục dữ liệu...', 'info');
        
        // Chuẩn bị dữ liệu khôi phục (lấy giá trị cũ, tránh ghi đè chữ 'Trống' vào trường thực)
        const restoreData = {};
        const changes = historyItem.changes || {};
        Object.keys(changes).forEach(key => {
            const oldVal = changes[key].old_value;
            restoreData[key] = oldVal === 'Trống' ? (key === 'totalCost' ? 0 : '') : oldVal;
        });

        // Bản ghi lịch sử đã rút gọn ảnh base64 lớn → không ghi đè nội dung hiện tại bằng dữ liệu bị cắt
        if (historyItem.contentTruncated && Object.prototype.hasOwnProperty.call(restoreData, 'content')) {
            delete restoreData.content;
            showToast('Lưu ý khôi phục', 'Bản ghi lịch sử này đã rút gọn ảnh base64 lớn nên bỏ qua khôi phục phần nội dung.', 'warning', 'warning');
            if (Object.keys(restoreData).length === 0) return;
        }

        // Cập nhật đơn hàng gốc
        await updateDoc(doc(db, "orders", orderId), restoreData);

        // Tạo bản ghi lịch sử mới ghi nhận hành động khôi phục
        const userName = localStorage.getItem('nevo_user') || 'Hệ thống';
        const restoreChanges = {};
        Object.keys(changes).forEach(key => {
            restoreChanges[key] = {
                label: changes[key].label || key,
                old_value: 'Trạng thái hiện tại',
                new_value: changes[key].old_value
            };
        });

        await addDoc(collection(db, "order_history"), {
            orderId: orderId,
            orderCode: historyItem.orderCode || 'N/A',
            operator: userName,
            timestamp: serverTimestamp(),
            action: 'RESTORE',
            details: `Khôi phục dữ liệu về phiên bản của ngày ${timeLabel}`,
            changes: restoreChanges
        });
        
        showToast('Khôi phục dữ liệu thành công!', 'success');
        
        // Reload lại bảng chính và Refresh Timeline
        if (window.renderOrdersTable) window.renderOrdersTable();
        if (window.renderDashboardTable) window.renderDashboardTable();
        
        // Refresh lại Timeline trong Drawer
        window.openHistoryDrawer(orderId, historyItem.orderCode);
        
    } catch (err) {
        console.error("Lỗi khôi phục:", err);
        showToast('Lỗi khi khôi phục: ' + err.message, 'error');
    }
};

window.closeHistoryDrawer = function() {
    const drawer = document.getElementById('historyDrawer');
    const overlay = document.getElementById('historyDrawerOverlay');
    const content = document.getElementById('historyDrawerContent');
    
    overlay.classList.replace('opacity-100', 'opacity-0');
    content.classList.replace('translate-x-0', 'translate-x-full');
    
    setTimeout(() => {
        drawer.classList.add('hidden');
    }, 500);
};

// ===== ORDER WINDOW CHECK SYSTEM (REALTIME & CACHED) =====
let indexOwInterval = null;
window._cachedOwSessions = null;
window._cachedOwConfig = null;

// Initialize realtime listeners for Order Window to avoid polling
if (db) {
    try {
        onSnapshot(doc(db, 'order_window_config', 'settings'), (snap) => {
            if (snap.exists()) {
                window._cachedOwConfig = snap.data();
                if (typeof window.updateIndexOwBanner === 'function') window.updateIndexOwBanner();
            }
        }, (err) => console.warn('OW Config snapshot error:', err));

        const qOwSessions = query(
            collection(db, 'order_window_sessions'),
            where('status', '==', 'active')
        );
        onSnapshot(qOwSessions, (snap) => {
            window._cachedOwSessions = [];
            snap.forEach(d => window._cachedOwSessions.push({ id: d.id, ...d.data() }));
            if (typeof window.updateIndexOwBanner === 'function') window.updateIndexOwBanner();
            if (typeof window.updateOrderCategoryDropdown === 'function') window.updateOrderCategoryDropdown();
        }, (err) => console.warn('OW Sessions snapshot error:', err));
    } catch (owInitErr) {
        console.warn('Failed to attach OW realtime listeners:', owInitErr);
    }
}

window.checkOrderWindowOpen = async function(category) {
    const role = (localStorage.getItem('nevo_role') || 'user').toLowerCase();
    if (role === 'admin' || role === 'manager') return { allowed: true };
    if (!db) return { allowed: true };
    try {
        const userId = localStorage.getItem('nevo_user_id') || localStorage.getItem('nevo_user') || '';
        const now = new Date();
        
        let sessions = window._cachedOwSessions;
        if (!sessions) {
            const q = query(
                collection(db, 'order_window_sessions'),
                where('status', '==', 'active')
            );
            const snap = await getDocs(q);
            sessions = [];
            snap.forEach(d => sessions.push({ id: d.id, ...d.data() }));
            window._cachedOwSessions = sessions;
        }

        let found = null;
        let openCategories = [];
        let shortestEnd = new Date(2100, 0, 1);
        sessions.forEach(s => {
            const end = s.endTime?.toDate ? s.endTime.toDate() : new Date(s.endTime);
            if (end > now) {
                const targets = s.targetUsers || ['all'];
                if (targets.includes('all') || targets.includes(userId)) {
                    const cats = s.targetCategories || ['all'];
                    if (cats.includes('all')) {
                        openCategories = ['all'];
                    } else {
                        cats.forEach(c => { if (!openCategories.includes(c) && !openCategories.includes('all')) openCategories.push(c); });
                    }
                    if (!category || cats.includes('all') || cats.includes(category)) {
                        if (end < shortestEnd) {
                            shortestEnd = end;
                            found = { allowed: true, endTime: end, reason: s.reason || '', targetCategories: cats };
                        }
                    }
                }
            }
        });
        if (found) {
            found.openCategories = openCategories;
            return found;
        }
        if (openCategories.length > 0 && category) {
            return { allowed: false, openCategories: openCategories, categoryBlocked: true };
        }
        return { allowed: false, openCategories: [] };
    } catch (e) {
        console.error('Check OW error:', e);
        return { allowed: true };
    }
};

window.updateOrderCategoryDropdown = async function() {
    if (!window.orderCategoriesData) return;
    const result = await window.checkOrderWindowOpen();
    let allowedCats = window.orderCategoriesData;
    if (!result.allowed) {
        allowedCats = [];
    } else if (result.openCategories && !result.openCategories.includes('all')) {
        allowedCats = window.orderCategoriesData.filter(c => result.openCategories.includes(c.name));
    }
    
    const catEl = document.getElementById('orderCategory');
    if (catEl) {
        const currentVal = catEl.value;
        catEl.innerHTML = '<option value="">- Chọn thể loại -</option>';
        allowedCats.forEach(cat => {
            const opt = document.createElement('option');
            opt.value = cat.name;
            opt.textContent = cat.name;
            catEl.appendChild(opt);
        });
        if (allowedCats.some(c => c.name === currentVal)) {
            catEl.value = currentVal;
        }
    }
};

window.updateIndexOwBanner = async function() {
    const role = (localStorage.getItem('nevo_role') || 'user').toLowerCase();
    const openBanner = document.getElementById('indexOwBanner');
    const closedBanner = document.getElementById('indexOwClosedBanner');
    const createBtn = document.getElementById('createOrderBtn');
    if (!openBanner || !closedBanner) return;
    if (role === 'admin' || role === 'manager') { openBanner.classList.add('hidden'); closedBanner.classList.add('hidden'); return; }

    let upcomingText = '';
    try {
        let config = window._cachedOwConfig;
        if (!config) {
            const configSnap = await getDoc(doc(db, 'order_window_config', 'settings'));
            if (configSnap.exists()) {
                config = configSnap.data();
                window._cachedOwConfig = config;
            }
        }
        if (config && config.autoEnabled) {
            const dayNames = ['Chủ Nhật','Thứ Hai','Thứ Ba','Thứ Tư','Thứ Năm','Thứ Sáu','Thứ Bảy'];
            const dayName = config.scheduledDay === -1 ? 'Hằng ngày' : dayNames[config.scheduledDay];
            upcomingText = `Lịch tự động tiếp theo: ${dayName} (${config.startTime || '08:00'} - ${config.endTime || '17:00'})`;
            
            const nextOpenEl = document.getElementById('indexOwNextOpen');
            if (nextOpenEl) nextOpenEl.textContent = upcomingText;
        }
    } catch(e) {}

    const result = await window.checkOrderWindowOpen();
    if (result.allowed && result.endTime) {
        openBanner.classList.remove('hidden');
        closedBanner.classList.add('hidden');
        if (createBtn) { createBtn.disabled = false; createBtn.style.opacity = '1'; createBtn.title = ''; }
        
        const cats = result.openCategories || result.targetCategories || ['all'];
        let catText = cats.includes('all') ? 'Tất cả thể loại' : cats.join(', ');
        
        const reasonEl = document.getElementById('indexOwReason');
        if (reasonEl) reasonEl.textContent = (result.reason || '') + ' | ' + catText;
        
        const upcomingEl = document.getElementById('indexOwUpcoming');
        if (upcomingEl && upcomingText) {
            upcomingEl.textContent = upcomingText;
        }

        if (indexOwInterval) clearInterval(indexOwInterval);
        const tick = function() {
            const diff = result.endTime - new Date();
            if (diff <= 0) {
                openBanner.classList.add('hidden'); closedBanner.classList.remove('hidden'); clearInterval(indexOwInterval);
                if (createBtn) { createBtn.disabled = true; createBtn.style.opacity = '0.5'; createBtn.title = 'Bảng đơn đã đóng'; }
                return;
            }
            
            const timerEl = document.getElementById('indexOwTimer');
            const labelEl = document.getElementById('indexOwTimerLabel');
            if (!timerEl) return;
            
            if (diff > 30 * 24 * 60 * 60 * 1000) {
                timerEl.textContent = 'Mở 24/7';
                timerEl.classList.remove('text-2xl');
                timerEl.classList.add('text-lg');
                if (labelEl) labelEl.classList.add('hidden');
                clearInterval(indexOwInterval);
            } else {
                timerEl.classList.add('text-2xl');
                timerEl.classList.remove('text-lg');
                if (labelEl) labelEl.classList.remove('hidden');
                const h = String(Math.floor(diff/3600000)).padStart(2,'0');
                const m = String(Math.floor((diff%3600000)/60000)).padStart(2,'0');
                const s = String(Math.floor((diff%60000)/1000)).padStart(2,'0');
                timerEl.textContent = h+':'+m+':'+s;
            }
        };
        tick();
        indexOwInterval = setInterval(tick, 1000);
    } else if (!result.allowed) {
        openBanner.classList.add('hidden');
        closedBanner.classList.remove('hidden');
        if (createBtn) { createBtn.disabled = true; createBtn.style.opacity = '0.5'; createBtn.title = 'Bảng đơn đang đóng. Liên hệ quản trị viên.'; }
    } else {
        openBanner.classList.add('hidden');
        closedBanner.classList.add('hidden');
    }
};

// Auto-check & create scheduled session from index page (One-time check on load)
window.indexAutoSchedulerCheck = async function() {
    if (!db) return;
    try {
        let config = window._cachedOwConfig;
        if (!config) {
            const configSnap = await getDoc(doc(db, 'order_window_config', 'settings'));
            if (!configSnap.exists()) return;
            config = configSnap.data();
            window._cachedOwConfig = config;
        }
        if (!config || !config.autoEnabled) return;
        const now = new Date();
        if (now.getDay() !== config.scheduledDay && config.scheduledDay !== -1) return;
        const [sH, sM] = (config.startTime||'08:00').split(':').map(Number);
        const [eH, eM] = (config.endTime||'17:00').split(':').map(Number);
        const startD = new Date(now); startD.setHours(sH,sM,0,0);
        const endD = new Date(now); endD.setHours(eH,eM,0,0);
        if (now < startD || now > endD) return;
        const todayStr = now.getFullYear() + '-' + String(now.getMonth()+1).padStart(2,'0') + '-' + String(now.getDate()).padStart(2,'0');
        const q = query(
            collection(db, 'order_window_sessions'),
            where('type','==','scheduled'),
            where('dateKey','==',todayStr)
        );
        const ex = await getDocs(q);
        if (!ex.empty) return;
        await addDoc(collection(db, 'order_window_sessions'), {
            type:'scheduled', status:'active',
            startTime: Timestamp.fromDate(startD),
            endTime: Timestamp.fromDate(endD),
            targetUsers:['all'],
            targetCategories: config.allowedCategories || ['all'],
            reason:'Lịch tự động '+ (config.scheduledDay === -1 ? 'Hằng ngày' : ['CN','T2','T3','T4','T5','T6','T7'][config.scheduledDay]),
            dateKey:todayStr, createdBy:'Hệ thống (Auto)', createdAt:serverTimestamp()
        });
    } catch(e) { console.error('Index auto-scheduler error:', e); }
};

// Initial check on load - no periodic polling to conserve quota
setTimeout(() => { 
    if (typeof window.indexAutoSchedulerCheck === 'function') window.indexAutoSchedulerCheck(); 
    if (typeof window.updateIndexOwBanner === 'function') window.updateIndexOwBanner(); 
}, 2000);


// Helper to extract maximum numeric order code from allOrdersData
function getMaxOrderNumFromCache() {
    let maxNum = 0;
    if (Array.isArray(window.allOrdersData)) {
        for (const o of window.allOrdersData) {
            if (o && typeof o.code === 'string' && o.code.startsWith('NV-')) {
                const raw = o.code.replace('NV-', '').trim();
                const num = parseInt(raw, 10);
                if (!isNaN(num) && num > maxNum) maxNum = num;
            }
        }
    }
    return maxNum;
}

// ===== CREATE ORDER HANDLER =====
window.handleCreateOrder = async function() {
    if (!checkPermission('create')) {
        showToast('Từ chối!', 'Bạn không có quyền tạo đơn hàng.', 'block', 'error');
        return;
    }

    if (window._isCreatingOrder) {
        console.warn("Đang trong quá trình tạo đơn, vui lòng đợi...");
        return;
    }

    const category = document.getElementById('orderCategory').value;
    if (!category || category === '- Chọn thể loại -') {
        showToast('Lỗi!', 'Vui lòng chọn thể loại cho đơn hàng.', 'error', 'error');
        return;
    }

    // Check Order Window with selected category
    const owResult = await window.checkOrderWindowOpen(category);
    if (!owResult.allowed) {
        if (owResult.categoryBlocked) {
            showToast('Thể loại bị khóa!', `Thể loại "${category}" hiện không được phép tạo đơn. Thể loại đang mở: ${(owResult.openCategories||[]).join(', ')}`, 'block', 'error');
        } else {
            showToast('Bảng đơn đang đóng!', 'Hiện tại chưa đến thời gian tạo đơn. Vui lòng liên hệ quản trị viên.', 'lock', 'error');
        }
        return;
    }
    const title = document.getElementById('orderTitle').value;
    const department = document.getElementById('department').value;
    const requester = document.getElementById('requester').value;
    const deadline = document.getElementById('deadline').value;
    _syncFullscreenEditorBack('orderEditor');
    const orderEditorEl = document.getElementById('orderEditor');
    if (orderEditorEl.querySelector('[data-img-uploading="1"]')) {
        showToast('Ảnh đang tải lên', 'Vui lòng đợi ảnh tải xong rồi hãy tạo đơn.', 'hourglass_top', 'warning');
        return;
    }
    const content = orderEditorEl.innerHTML;
    const contentSizeKB = _contentSizeKB(content);
    if (contentSizeKB > 900) {
        showToast('Nội dung quá lớn!', `Nội dung đang là ${contentSizeKB} KB, vượt giới hạn lưu trữ 1MB. Hãy xóa bớt ảnh/bảng hoặc dùng nút "Chèn ảnh" để tải ảnh lên máy chủ ảnh.`, 'error', 'error');
        return;
    }
    // Removed fields default to empty
    const deployDate = '';
    const stylist = '';
    const assignedVideo = '';
    const assignedPhoto = '';
    const assignedDesign = '';
    
    if (!title || !deadline) {
        showToast('Lỗi!', 'Vui lòng điền đủ tiêu đề và hạn chót.', 'error', 'error');
        return;
    }
    
    const btn = document.getElementById('submitOrderBtn');
    const originalText = btn.innerHTML;
    btn.innerHTML = '<span class="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>Đang xử lý...';
    btn.disabled = true;
    window._isCreatingOrder = true;
    
    let allocatedCode = '';
    let newOrderId = '';

    try {
        if (!db) {
            throw new Error("Không thể kết nối cơ sở dữ liệu.");
        }

        const counterRef = doc(db, "counters", "orders");
        const newOrderRef = doc(collection(db, "orders"));
        newOrderId = newOrderRef.id;

        try {
            // ATOMIC TRANSACTION: Đảm bảo 100% không bao giờ trùng mã
            // 1. Đọc counter hiện tại
            // 2. Tìm số lớn nhất giữa counter và danh sách đơn đã load
            // 3. Quét kiểm tra khóa bảo lưu trong collection "order_codes"
            // 4. Ghi bảo lưu mã, tăng counter và tạo đơn HÀNG TẤT CẢ TRONG CÙNG 1 TRANSACTION
            allocatedCode = await runTransaction(db, async (transaction) => {
                const sfDoc = await transaction.get(counterRef);
                const currentCounter = sfDoc.exists() ? (Number(sfDoc.data().count) || 0) : 0;
                const localMax = getMaxOrderNumFromCache();
                let candidateNum = Math.max(currentCounter, localMax);
                let assigned = null;

                for (let attempt = 0; attempt < 50; attempt++) {
                    candidateNum++;
                    const candidateCode = 'NV-' + candidateNum.toString().padStart(4, '0');

                    // Kiểm tra không trùng trong dữ liệu đơn đã load
                    const existsLocally = Array.isArray(window.allOrdersData) &&
                        window.allOrdersData.some(o => o && o.code === candidateCode);
                    if (existsLocally) continue;

                    // Kiểm tra khóa bảo lưu duy nhất trong collection order_codes
                    const codeRef = doc(db, "order_codes", candidateCode);
                    const codeSnap = await transaction.get(codeRef);
                    if (!codeSnap.exists()) {
                        // Khóa mã này ngay trong transaction
                        transaction.set(codeRef, {
                            code: candidateCode,
                            orderId: newOrderRef.id,
                            requester: requester || '',
                            title: title || '',
                            createdAt: serverTimestamp()
                        });
                        assigned = candidateCode;
                        break;
                    }
                }

                if (!assigned) {
                    throw new Error("Không thể cấp phát mã đơn sau 50 lần thử.");
                }

                // Cập nhật counter đồng bộ
                transaction.set(counterRef, {
                    count: candidateNum,
                    lastAllocatedCode: assigned,
                    updatedAt: serverTimestamp()
                }, { merge: true });

                // Tạo đơn hàng nguyên tử cùng transaction
                transaction.set(newOrderRef, {
                    code: assigned,
                    department: department,
                    requester: requester,
                    title: title,
                    deadline: deadline,
                    deployDate: deployDate,
                    content: content,
                    category: category,
                    stylist: stylist,
                    assignedVideo: assignedVideo,
                    assignedPhoto: assignedPhoto,
                    assignedDesign: assignedDesign,
                    status: 'Chờ duyệt',
                    createdAt: serverTimestamp()
                });

                return assigned;
            });
        } catch (txError) {
            console.warn("Transaction counter error. Kích hoạt cấp mã dự phòng thông minh bảo đảm duy nhất:", txError);
            
            // SMART FALLBACK: Luôn đồng bộ counter và khóa bảo lưu mã
            let fallbackNum = getMaxOrderNumFromCache();
            try {
                const cSnap = await getDoc(counterRef);
                if (cSnap.exists()) {
                    fallbackNum = Math.max(fallbackNum, Number(cSnap.data().count) || 0);
                }
            } catch (e) {}

            let assigned = null;
            for (let attempt = 0; attempt < 50; attempt++) {
                fallbackNum++;
                const candidateCode = 'NV-' + fallbackNum.toString().padStart(4, '0');

                if (Array.isArray(window.allOrdersData) && window.allOrdersData.some(o => o && o.code === candidateCode)) {
                    continue;
                }

                try {
                    const codeSnap = await getDoc(doc(db, "order_codes", candidateCode));
                    if (codeSnap.exists()) continue;
                } catch (e) {}

                assigned = candidateCode;
                break;
            }

            if (!assigned) {
                fallbackNum++;
                assigned = 'NV-' + fallbackNum.toString().padStart(4, '0');
            }

            allocatedCode = assigned;

            // Ghi bảo lưu mã và cập nhật counter
            try {
                await setDoc(doc(db, "order_codes", allocatedCode), {
                    code: allocatedCode,
                    orderId: newOrderRef.id,
                    requester: requester || '',
                    title: title || '',
                    createdAt: serverTimestamp()
                }, { merge: true });

                await setDoc(counterRef, {
                    count: fallbackNum,
                    lastAllocatedCode: allocatedCode,
                    updatedAt: serverTimestamp()
                }, { merge: true });
            } catch (reserveErr) {
                console.warn("Lỗi ghi reservation/counter dự phòng:", reserveErr);
            }

            // Ghi đơn hàng mới
            await setDoc(newOrderRef, {
                code: allocatedCode,
                department: department,
                requester: requester,
                title: title,
                deadline: deadline,
                deployDate: deployDate,
                content: content,
                category: category,
                stylist: stylist,
                assignedVideo: assignedVideo,
                assignedPhoto: assignedPhoto,
                assignedDesign: assignedDesign,
                status: 'Chờ duyệt',
                createdAt: serverTimestamp()
            });
        }

        // LOG ACTIVITY & REALTIME NOTIFICATION + WEBHOOK
        if (window.logActivity) {
            window.logActivity('create', `Đơn hàng mới ${allocatedCode}`, `${requester || 'Ai đó'} vừa khởi tạo đơn hàng: ${title}`, newOrderId, allocatedCode);
        }
        if (typeof window.createAppNotification === 'function') {
            window.createAppNotification({
                title: `🆕 Đơn hàng mới #${allocatedCode}: ${title}`,
                body: `Phòng ban: ${department || '-'} · Người yêu cầu: ${requester || '-'} · Hạn: ${deadline}`,
                type: 'create',
                orderId: newOrderId,
                orderCode: allocatedCode,
                targetAll: true,
                webhookEvent: 'order_created'
            });
        }
        
        showToast('Thành công!', `Đơn hàng ${allocatedCode} đã được tự động cấp và lưu trên hệ thống.`, 'check_circle', 'success');
        
        setTimeout(() => {
            navigateTo('orders');
            const titleEl = document.getElementById('orderTitle');
            const editorEl = document.getElementById('orderEditor');
            const deadlineEl = document.getElementById('deadline');
            const catEl = document.getElementById('orderCategory');
            if (titleEl) titleEl.value = '';
            if (editorEl) editorEl.innerHTML = '';
            if (deadlineEl) deadlineEl.value = '';
            if (catEl) catEl.selectedIndex = 0;
        }, 800);
    } catch (error) {
        console.error("Lỗi tạo đơn:", error);
        if (error?.code === 'resource-exhausted' || (error?.message && error.message.toLowerCase().includes('quota'))) {
            showToast('Hạn mức hệ thống!', 'Hệ thống Firebase đạt giới hạn truy vấn trong ngày. Vui lòng liên hệ quản trị viên hoặc thử lại sau.', 'warning', 'error');
        } else {
            showToast('Lỗi!', 'Không thể lưu lên mạng. Kiểm tra kết nối (' + (error.message || 'Lỗi không xác định') + ').', 'error', 'error');
        }
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
        window._isCreatingOrder = false;
    }
};


// ===== Load online data into tables with Filters and Actions =====
window.allOrdersData = [];
window.departmentsData = [];
window.orderStatusesData = [];
window.allUsersData = [];
window.orderCategoriesData = [];
window.currentFilteredOrders = [];
window.allActivitiesData = [];

let currentTablePage = 0;
const itemsPerPage = 50;
let sortConfig = { key: 'createdAt', direction: 'desc' };
let isManualSortActive = false;
let columnFilters = {};
window.currentOrdersView = 'table';
window.weeklyBoardWeekOffset = 0;

window.toggleSort = function(key) {
    if (sortConfig.key === key) {
        sortConfig.direction = sortConfig.direction === 'asc' ? 'desc' : 'asc';
    } else {
        sortConfig.key = key;
        sortConfig.direction = 'desc';
    }
    isManualSortActive = true;
    currentTablePage = 0;
    window.renderOrdersTable();
};

window.updateColumnFilter = function(key, val) {
    if (!val) delete columnFilters[key];
    else columnFilters[key] = val.toLowerCase();
    currentTablePage = 0; // Reset to page 1 on filter
    window.renderOrdersTable();
};

window.toggleColumnFilter = function(key, val, isChecked) {
    if (!columnFilters[key]) columnFilters[key] = [];
    if (!Array.isArray(columnFilters[key])) columnFilters[key] = []; // Safety

    if (val === 'ALL') {
        columnFilters[key] = [];
        // Uncheck other checkboxes in this specific menu
        const menu = document.getElementById(`menu-${key}`) || (key === 'assignedVideo' ? document.getElementById('menu-video') : null) || (key === 'assignedPhoto' ? document.getElementById('menu-photo') : null) || (key === 'assignedDesign' ? document.getElementById('menu-design') : null);
        if(menu) menu.querySelectorAll('input[type="checkbox"]').forEach(c => c.checked = false);
    } else {
        if (isChecked) {
            if (!columnFilters[key].includes(val)) columnFilters[key].push(val);
        } else {
            columnFilters[key] = columnFilters[key].filter(v => v !== val);
        }
    }

    if (columnFilters[key].length === 0) delete columnFilters[key];
    
    // Update Trigger Label
    const trigger = document.getElementById(`trigger-${key}`);
    if(trigger) {
        const count = columnFilters[key] ? columnFilters[key].length : 0;
        const originalLabel = trigger.getAttribute('data-label');
        trigger.textContent = count > 0 ? `${originalLabel} (${count})` : originalLabel;
    }

    // Highlight "All" option if no filters
    const allBtn = document.getElementById(`all-${key}`);
    if(allBtn) {
        if(!columnFilters[key] || columnFilters[key].length === 0) allBtn.classList.add('all-active');
        else allBtn.classList.remove('all-active');
    }

    currentTablePage = 0;
    window.renderOrdersTable();
};

window.clearAllFilters = function() {
    columnFilters = {};
    // Reset Search Inputs
    if (document.getElementById('filterSearch')) document.getElementById('filterSearch').value = '';
    if (document.getElementById('filterStatus')) document.getElementById('filterStatus').value = '';
    
    // Reset Quick Filter Buttons UI
    document.querySelectorAll('.quick-filter-btn').forEach(btn => {
        const isAll = btn.id === 'qf-all';
        btn.classList.toggle('bg-primary', isAll);
        btn.classList.toggle('text-white', isAll);
        btn.classList.toggle('bg-white', !isAll);
        btn.classList.toggle('border', !isAll);
        btn.classList.toggle('border-slate-200', !isAll);
        btn.classList.toggle('text-slate-600', !isAll);
    });

    // Reset Filter Row Inputs & Date Range Inputs
    document.querySelectorAll('.column-filter, .date-range-menu input[type="date"]').forEach(input => {
        input.value = '';
    });
    
    // Uncheck all Multi-selects
    document.querySelectorAll('.multi-select-menu input[type="checkbox"]').forEach(cb => {
        cb.checked = false;
    });
    
    // Reset Sort & Grouping
    sortConfig = { key: 'createdAt', direction: 'desc' };
    isManualSortActive = false;
    
    // Reset Sort Icons in Headers
    document.querySelectorAll('.sort-icon').forEach(icon => {
        icon.textContent = 'unfold_more';
        icon.classList.remove('active');
    });

    // Reset Multi-select Triggers
    document.querySelectorAll('.multi-select-trigger, .date-range-trigger').forEach(trigger => {
        trigger.textContent = trigger.getAttribute('data-label');
        trigger.classList.remove('active');
        trigger.style.color = '';
        trigger.style.borderColor = '';
        // Highlight "All" option
        const key = trigger.id.replace('trigger-', '');
        const allBtn = document.getElementById(`all-${key}`);
        if(allBtn) allBtn.classList.add('all-active');
    });

    // Reset Week Filter buttons
    const btnWeekThis = document.getElementById('btnWeekThis');
    const btnWeekNext = document.getElementById('btnWeekNext');
    if (btnWeekThis) btnWeekThis.classList.remove('active');
    if (btnWeekNext) btnWeekNext.classList.remove('active');

    // Close calendar sync dropdown
    const calMenu = document.getElementById('calendarSyncDropdown');
    if (calMenu) calMenu.classList.add('hidden');

    // Also close all menus
    document.querySelectorAll('.multi-select-menu, .date-range-menu').forEach(m => m.classList.remove('show'));

    currentTablePage = 0;
    if (window.currentOrdersView === 'weekly' && window.renderWeeklyBoard) {
        window.renderWeeklyBoard();
    } else {
        window.renderOrdersTable();
    }
    showToast('Đã xóa bộ lọc', 'Bộ lọc và sắp xếp đã được đưa về mặc định', 'filter_list_off', 'info');
};

// Close dropdowns when clicking outside
document.addEventListener('click', (e) => {
    if (!e.target.closest('.multi-select-container') && !e.target.closest('.date-range-container')) {
        document.querySelectorAll('.multi-select-menu, .date-range-menu').forEach(menu => menu.classList.remove('show'));
    }
    if (!e.target.closest('#calendarSyncMenuContainer')) {
        const calMenu = document.getElementById('calendarSyncDropdown');
        if (calMenu) calMenu.classList.add('hidden');
    }
});

window.toggleMultiSelect = function(id) {
    const menu = document.getElementById(id);
    if (!menu) return;
    const isShown = menu.classList.contains('show');
    document.querySelectorAll('.multi-select-menu, .date-range-menu').forEach(m => m.classList.remove('show'));
    if (!isShown) menu.classList.add('show');
};

window.toggleDateRange = function(id) {
    const menu = document.getElementById('menu-' + id);
    if (!menu) return;
    const isShown = menu.classList.contains('show');
    document.querySelectorAll('.multi-select-menu, .date-range-menu').forEach(m => m.classList.remove('show'));
    if (!isShown) menu.classList.add('show');
};

window.updateDateRangeFilter = function(baseKey, val, suffix) {
    const fullKey = baseKey + '_' + suffix;
    if (!val) delete columnFilters[fullKey];
    else columnFilters[fullKey] = val;
    
    // Update Trigger Label
    const start = columnFilters[baseKey + '_start'];
    const end = columnFilters[baseKey + '_end'];
    const trigger = document.getElementById(`trigger-${baseKey}`);
    if (trigger) {
        if (start || end) {
            const s = start ? start.split('-').slice(1).reverse().join('/') : '...';
            const e = end ? end.split('-').slice(1).reverse().join('/') : '...';
            trigger.textContent = `${s} - ${e}`;
            trigger.style.color = '#b80035';
            trigger.style.borderColor = '#b80035';
        } else {
            trigger.textContent = trigger.getAttribute('data-label');
            trigger.style.color = '';
            trigger.style.borderColor = '';
        }
    }
    
    currentTablePage = 0;
    window.renderOrdersTable();
};

// Close on escape
document.addEventListener('keydown', (e) => {
    if(e.key === 'Escape') {
        document.querySelectorAll('.multi-select-menu, .date-range-menu').forEach(m => m.classList.remove('show'));
    }
});

// Global Badge Helpers
window.getCategoryBadge = function(cat) {
    if (!cat || cat === '-') return '<span class="text-slate-400">-</span>';
    let classes = 'bg-slate-100 text-slate-600';
    if (cat.includes('Video')) classes = 'bg-blue-100 text-blue-700 border-blue-200';
    if (cat.includes('Hình Ảnh')) classes = 'bg-emerald-100 text-emerald-700 border-emerald-200';
    if (cat.includes('Livestream')) classes = 'bg-rose-100 text-rose-700 border-rose-200';
    if (cat.includes('Giả Live')) classes = 'bg-amber-100 text-amber-700 border-amber-200';
    return `<span class="inline-flex items-center px-2.5 py-1 rounded-lg text-[10px] font-black border ${classes} uppercase tracking-widest shadow-sm">
        <span class="w-1.5 h-1.5 rounded-full mr-1.5 ${cat.includes('Video')?'bg-blue-400':cat.includes('Hình Ảnh')?'bg-emerald-400':cat.includes('Livestream')?'bg-rose-400':'bg-amber-400'}"></span>
        ${cat}
    </span>`;
};

// Safe encode for HTML attributes - escapes quotes, ampersands, angle brackets
function safeAttr(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, ' ').replace(/\r/g, '');
}

// Safe encode for use inside JS string in HTML attributes
function safeEncodeForAttr(str) {
    return encodeURIComponent(str || '').replace(/'/g, '%27');
}
window.safeEncodeForAttr = safeEncodeForAttr;

function formatDateDisplay(dateStr) {
    if (!dateStr) return '-';
    if (dateStr.toDate) { // Check for Firestore Timestamp
        const d = dateStr.toDate();
        return `${d.getDate().toString().padStart(2,'0')}/${(d.getMonth()+1).toString().padStart(2,'0')} ${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`;
    }
    if (typeof dateStr === 'string' && dateStr.includes('T')) {
        const d = new Date(dateStr);
        return `${d.getDate().toString().padStart(2,'0')}/${(d.getMonth()+1).toString().padStart(2,'0')} ${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`;
    }
    if (typeof dateStr === 'string' && dateStr.includes('-')) {
        return dateStr.split('-').reverse().join('/');
    }
    return dateStr;
}

function getDayOfWeekVN(date) {
    const days = ['CHỦ NHẬT', 'THỨ 2', 'THỨ 3', 'THỨ 4', 'THỨ 5', 'THỨ 6', 'THỨ 7'];
    return days[date.getDay()];
}

function formatGroupValue(val, key) {
    if (!val) return 'KHÔNG XÁC ĐỊNH';
    if (['createdAt', 'orderDate', 'deployDate', 'deadline'].includes(key)) {
        const ymd = toLocalYMD(val);
        if (!ymd) return 'NGÀY KHÔNG HỢP LỆ';
        const [y, m, d] = ymd.split('-').map(Number);
        const dt = new Date(y, m - 1, d);
        return `${getDayOfWeekVN(dt)}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
    }
    
    // Map keys to readable labels if needed
    const labels = {
        'department': 'Phòng ban',
        'status': 'Trạng thái',
        'category': 'Thể loại',
        'requester': 'Thành viên',
        'stylist': 'Stylist',
        'assignedVideo': 'Video',
        'assignedPhoto': 'Photo',
        'assignedDesign': 'Design',
        'code': 'Mã đơn'
    };
    const label = labels[key] || '';
    return label ? `${label}: ${String(val).toUpperCase()}` : String(val).toUpperCase();
}

function getNormalizedGroupValue(data, key) {
    const val = key === 'orderDate' ? (data.orderDate || data.createdAt) : data[key];
    if (!val) return 'null';
    if (['createdAt', 'orderDate', 'deployDate', 'deadline'].includes(key)) {
        return toLocalYMD(val) || 'invalid';
    }
    return String(val);
}

function getGroupIcon(key) {
    const icons = {
        'createdAt': 'calendar_today',
        'deployDate': 'event_available',
        'deadline': 'timer',
        'requester': 'person',
        'stylist': 'palette',
        'assignedVideo': 'video_library',
        'assignedPhoto': 'photo_camera',
        'assignedDesign': 'palette',
        'department': 'domain',
        'status': 'label',
        'category': 'category',
        'code': 'tag'
    };
    return icons[key] || 'folder';
}

window.setQuickFilter = function(status, clickedBtn) {
    const filterStatusEl = document.getElementById('filterStatus');
    if (filterStatusEl) filterStatusEl.value = status;
    document.querySelectorAll('.quick-filter-btn').forEach(btn => {
        const matchByOnclick = !clickedBtn && btn.getAttribute('onclick')?.includes(`'${status}'`);
        const isActive = clickedBtn ? btn === clickedBtn : matchByOnclick;
        btn.classList.toggle('bg-primary', isActive);
        btn.classList.toggle('text-white', isActive);
        btn.classList.toggle('bg-white', !isActive);
        btn.classList.toggle('border', !isActive);
        btn.classList.toggle('border-slate-200', !isActive);
        btn.classList.toggle('text-slate-600', !isActive);
    });
    currentTablePage = 0;
    if (window.currentOrdersView === 'weekly' && window.renderWeeklyBoard) {
        window.renderWeeklyBoard();
    } else if (window.currentOrdersView === 'kanban' && window.renderKanbanBoard) {
        window.renderKanbanBoard();
    } else {
        window.renderOrdersTable();
    }
};

// =========================================================================
// WEEKLY PLANNER & PERSONAL CALENDAR INTEGRATION
// =========================================================================

if (!window._normalizeDateToYMD) {
    window._normalizeDateToYMD = function(dateVal) {
        if (!dateVal) return '';
        if (dateVal.toDate && typeof dateVal.toDate === 'function') {
            const d = dateVal.toDate();
            return `${d.getFullYear()}-${(d.getMonth()+1).toString().padStart(2,'0')}-${d.getDate().toString().padStart(2,'0')}`;
        }
        if (dateVal.seconds) {
            const d = new Date(dateVal.seconds * 1000);
            return `${d.getFullYear()}-${(d.getMonth()+1).toString().padStart(2,'0')}-${d.getDate().toString().padStart(2,'0')}`;
        }
        if (typeof dateVal === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateVal)) {
            return dateVal;
        }
        if (typeof dateVal === 'string' && dateVal.includes('T')) {
            return dateVal.split('T')[0];
        }
        if (dateVal instanceof Date && !isNaN(dateVal.getTime())) {
            return `${dateVal.getFullYear()}-${(dateVal.getMonth()+1).toString().padStart(2,'0')}-${dateVal.getDate().toString().padStart(2,'0')}`;
        }
        if (typeof dateVal === 'string' && /^\d{2}\/\d{2}\/\d{4}$/.test(dateVal)) {
            const parts = dateVal.split('/');
            return `${parts[2]}-${parts[1]}-${parts[0]}`;
        }
        return '';
    };
}

window.getMondayOfWeek = function(d = new Date()) {
    const date = new Date(d);
    const day = date.getDay();
    const diff = date.getDate() - day + (day === 0 ? -6 : 1);
    const monday = new Date(date.setDate(diff));
    monday.setHours(0, 0, 0, 0);
    return monday;
};

window.getWeekRange = function(offsetWeeks = 0) {
    offsetWeeks = parseInt(offsetWeeks, 10) || 0;
    const today = new Date();
    const monday = window.getMondayOfWeek(today);
    monday.setDate(monday.getDate() + offsetWeeks * 7);

    const daysOfWeek = ['THỨ 2', 'THỨ 3', 'THỨ 4', 'THỨ 5', 'THỨ 6', 'THỨ 7', 'CHỦ NHẬT'];
    const days = [];
    const todayStr = window._normalizeDateToYMD(today);

    for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        const ymd = window._normalizeDateToYMD(d);
        days.push({
            date: d,
            dateStr: ymd,
            dayName: daysOfWeek[i],
            dateDisplay: `${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}`,
            fullDisplay: `${daysOfWeek[i]}, ${d.getDate().toString().padStart(2, '0')}/${(d.getMonth() + 1).toString().padStart(2, '0')}`,
            isToday: ymd === todayStr
        });
    }

    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    sunday.setHours(23, 59, 59, 999);

    return {
        startDate: monday,
        endDate: sunday,
        startStr: window._normalizeDateToYMD(monday),
        endStr: window._normalizeDateToYMD(sunday),
        title: `${days[0].dateDisplay} - ${days[6].dateDisplay}/${sunday.getFullYear()}`,
        days: days
    };
};

window.filterOrdersByWeek = function(offsetWeeks = 0, event) {
    if (event) event.stopPropagation();
    offsetWeeks = parseInt(offsetWeeks, 10) || 0;
    window.weeklyBoardWeekOffset = offsetWeeks;

    const btnThis = document.getElementById('btnWeekThis');
    const btnNext = document.getElementById('btnWeekNext');

    // Kiểm tra nếu đang active nút này thì bấm lại để tắt bộ lọc
    const isAlreadyActive = (offsetWeeks === 0 && btnThis?.classList.contains('active')) ||
                            (offsetWeeks === 1 && btnNext?.classList.contains('active'));

    if (isAlreadyActive) {
        delete columnFilters['deployDate_start'];
        delete columnFilters['deployDate_end'];
        btnThis?.classList.remove('active');
        btnNext?.classList.remove('active');
        const trigger = document.getElementById('trigger-deployDate');
        if (trigger) {
            trigger.textContent = trigger.getAttribute('data-label');
            trigger.style.color = '';
            trigger.style.borderColor = '';
        }
        const startInput = document.getElementById('deployDate_start');
        const endInput = document.getElementById('deployDate_end');
        if (startInput) startInput.value = '';
        if (endInput) endInput.value = '';

        currentTablePage = 0;
        if (window.currentOrdersView === 'weekly' && window.renderWeeklyBoard) {
            window.renderWeeklyBoard();
        } else {
            window.renderOrdersTable();
        }
        showToast('Đã bỏ lọc tuần', 'Hiển thị toàn bộ ngày triển khai', 'filter_list_off', 'info');
        return;
    }

    const range = window.getWeekRange(offsetWeeks);
    columnFilters['deployDate_start'] = range.startStr;
    columnFilters['deployDate_end'] = range.endStr;

    // Tự động sắp xếp tăng dần theo ngày triển khai để xem theo thứ tự đầu tuần -> cuối tuần
    sortConfig = { key: 'deployDate', direction: 'asc' };
    isManualSortActive = true;

    // Cập nhật trạng thái nút
    if (btnThis) {
        if (offsetWeeks === 0) btnThis.classList.add('active');
        else btnThis.classList.remove('active');
    }
    if (btnNext) {
        if (offsetWeeks === 1) btnNext.classList.add('active');
        else btnNext.classList.remove('active');
    }

    // Cập nhật trigger cột Ngày triển khai
    const trigger = document.getElementById('trigger-deployDate');
    if (trigger) {
        trigger.textContent = `${offsetWeeks === 0 ? 'Tuần này' : 'Tuần tới'} (${range.days[0].dateDisplay} - ${range.days[6].dateDisplay})`;
        trigger.style.color = '#b80035';
        trigger.style.borderColor = '#b80035';
    }

    // Cập nhật input trong menu lọc
    const startInput = document.getElementById('deployDate_start');
    const endInput = document.getElementById('deployDate_end');
    if (startInput) startInput.value = range.startStr;
    if (endInput) endInput.value = range.endStr;

    currentTablePage = 0;
    if (window.currentOrdersView === 'weekly' && window.renderWeeklyBoard) {
        window.renderWeeklyBoard();
    } else {
        window.renderOrdersTable();
    }

    const weekLabel = offsetWeeks === 0 ? 'Tuần này' : 'Tuần tới';
    showToast(`Đã lọc: ${weekLabel}`, `Từ ${range.days[0].dateDisplay} đến ${range.days[6].dateDisplay}`, 'calendar_today', 'success');
};

window.applyDeployDateShortcut = function(type) {
    const today = new Date();
    let startStr = '', endStr = '', label = '';

    if (type === 'today') {
        startStr = window._normalizeDateToYMD(today);
        endStr = startStr;
        label = 'Hôm nay';
    } else if (type === 'thisWeek') {
        window.filterOrdersByWeek(0);
        const menu = document.getElementById('menu-deployDate');
        if (menu) menu.classList.remove('show');
        return;
    } else if (type === 'nextWeek') {
        window.filterOrdersByWeek(1);
        const menu = document.getElementById('menu-deployDate');
        if (menu) menu.classList.remove('show');
        return;
    } else if (type === 'thisMonth') {
        const y = today.getFullYear();
        const m = today.getMonth();
        const firstDay = new Date(y, m, 1);
        const lastDay = new Date(y, m + 1, 0);
        startStr = window._normalizeDateToYMD(firstDay);
        endStr = window._normalizeDateToYMD(lastDay);
        label = `Tháng ${m + 1}`;
    }

    if (startStr && endStr) {
        columnFilters['deployDate_start'] = startStr;
        columnFilters['deployDate_end'] = endStr;
        sortConfig = { key: 'deployDate', direction: 'asc' };
        isManualSortActive = true;

        const startInput = document.getElementById('deployDate_start');
        const endInput = document.getElementById('deployDate_end');
        if (startInput) startInput.value = startStr;
        if (endInput) endInput.value = endStr;

        const trigger = document.getElementById('trigger-deployDate');
        if (trigger) {
            trigger.textContent = `${label} (${formatDateDisplay(startStr)} - ${formatDateDisplay(endStr)})`;
            trigger.style.color = '#b80035';
            trigger.style.borderColor = '#b80035';
        }

        currentTablePage = 0;
        if (window.currentOrdersView === 'weekly' && window.renderWeeklyBoard) {
            window.renderWeeklyBoard();
        } else {
            window.renderOrdersTable();
        }

        const menu = document.getElementById('menu-deployDate');
        if (menu) menu.classList.remove('show');
        showToast(`Đã lọc: ${label}`, `${formatDateDisplay(startStr)} - ${formatDateDisplay(endStr)}`, 'event_available', 'success');
    }
};

window.switchOrdersView = function(viewMode) {
    window.currentOrdersView = viewMode || 'table';
    const tableWrapper = document.getElementById('ordersTableWrapper');
    const paginationWrapper = document.getElementById('ordersPaginationWrapper');
    const weeklyBoardWrapper = document.getElementById('ordersWeeklyBoardWrapper');
    const kanbanWrapper = document.getElementById('ordersKanbanWrapper');
    const btns = [
        { el: document.getElementById('btnViewTable'), mode: 'table' },
        { el: document.getElementById('btnViewWeekly'), mode: 'weekly' },
        { el: document.getElementById('btnViewKanban'), mode: 'kanban' }
    ];

    if (tableWrapper) tableWrapper.classList.toggle('hidden', viewMode !== 'table');
    if (paginationWrapper) paginationWrapper.classList.toggle('hidden', viewMode !== 'table');
    if (weeklyBoardWrapper) weeklyBoardWrapper.classList.toggle('hidden', viewMode !== 'weekly');
    if (kanbanWrapper) kanbanWrapper.classList.toggle('hidden', viewMode !== 'kanban');

    btns.forEach(({ el, mode }) => {
        if (!el) return;
        const active = mode === window.currentOrdersView;
        el.classList.toggle('bg-white', active);
        el.classList.toggle('dark:bg-slate-800', active);
        el.classList.toggle('text-slate-800', active);
        el.classList.toggle('dark:text-white', active);
        el.classList.toggle('shadow-sm', active);
        el.classList.toggle('text-slate-500', !active);
        el.classList.toggle('hover:text-slate-800', !active);
        el.classList.toggle('dark:text-slate-400', !active);
        el.classList.toggle('dark:hover:text-white', !active);
    });

    if (viewMode === 'weekly') {
        window.renderWeeklyBoard?.();
    } else if (viewMode === 'kanban') {
        window.computeFilteredOrders(); // Chỉ tính lại window.currentFilteredOrders, không dựng lại bảng đang ẩn
        window.renderKanbanBoard?.();
    } else {
        window.renderOrdersTable();
    }
};

window.navigateWeeklyBoard = function(delta) {
    if (delta === 0) {
        window.weeklyBoardWeekOffset = 0;
    } else {
        window.weeklyBoardWeekOffset = (window.weeklyBoardWeekOffset || 0) + delta;
    }
    window.renderWeeklyBoard();
};

window.renderWeeklyBoard = function() {
    const grid = document.getElementById('weeklyBoardGrid');
    if (!grid) return;

    const range = window.getWeekRange(window.weeklyBoardWeekOffset || 0);

    // Cập nhật tiêu đề khoảng ngày tuần
    const titleEl = document.getElementById('weeklyBoardDateRangeTitle');
    if (titleEl) {
        const offset = window.weeklyBoardWeekOffset || 0;
        let badge = '';
        if (offset === 0) badge = ' <span class="text-xs px-2 py-0.5 bg-primary/10 text-primary font-bold rounded-full ml-1.5">Tuần này</span>';
        else if (offset === 1) badge = ' <span class="text-xs px-2 py-0.5 bg-blue-100 text-blue-700 font-bold rounded-full ml-1.5">Tuần tới</span>';
        else if (offset === -1) badge = ' <span class="text-xs px-2 py-0.5 bg-slate-100 text-slate-600 font-bold rounded-full ml-1.5">Tuần trước</span>';
        titleEl.innerHTML = `${range.title}${badge}`;
    }

    // Highlight nút Tuần này
    const currentBtn = document.getElementById('weeklyCurrentBadgeBtn');
    if (currentBtn) {
        if ((window.weeklyBoardWeekOffset || 0) === 0) {
            currentBtn.classList.add('bg-primary', 'text-white');
            currentBtn.classList.remove('bg-primary/10', 'text-primary');
        } else {
            currentBtn.classList.remove('bg-primary', 'text-white');
            currentBtn.classList.add('bg-primary/10', 'text-primary');
        }
    }

    // Lọc đơn hàng cho tuần đang chọn
    const activeTab = document.querySelector('.quick-filter-tabs button.active')?.id || 'tab-all';
    const currentUserName = localStorage.getItem('nevo_user') || '';
    const qSearch = document.getElementById('filterSearch')?.value.trim().toLowerCase();
    const qStatus = document.getElementById('filterStatus')?.value;

    let weekOrders = (window.allOrdersData || []).filter(data => {
        if (activeTab === 'tab-my') {
            const isRelated = data.requester === currentUserName || data.stylist === currentUserName || data.assignedVideo === currentUserName || data.assignedPhoto === currentUserName || data.assignedDesign === currentUserName;
            if (!isRelated) return false;
        }

        if (qSearch) {
            const code = (data.code || '').toLowerCase();
            const title = (data.title || '').toLowerCase();
            const requester = (data.requester || '').toLowerCase();
            const category = (data.category || '').toLowerCase();
            if (!code.includes(qSearch) && !title.includes(qSearch) && !requester.includes(qSearch) && !category.includes(qSearch)) return false;
        }

        if (qStatus && data.status !== qStatus) return false;

        const dateStr = window._normalizeDateToYMD(data.deployDate);
        if (!dateStr) return false;
        return dateStr >= range.startStr && dateStr <= range.endStr;
    });

    // Thống kê nhanh
    const statsEl = document.getElementById('weeklyBoardStats');
    if (statsEl) {
        let compCount = 0;
        let procCount = 0;
        weekOrders.forEach(o => {
            if (o.status === 'Hoàn thành') compCount++;
            else if (o.status !== 'Hủy') procCount++;
        });
        statsEl.innerHTML = `Tổng: <span class="font-extrabold text-primary font-headline">${weekOrders.length} đơn</span> (${compCount} xong, ${procCount} đang xử lý)`;
    }

    const summaryTop = document.getElementById('tableResultsSummaryTop');
    if (summaryTop) {
        summaryTop.textContent = `Lưới tuần: ${weekOrders.length} đơn (${range.title})`;
    }

    // Render 7 cột (Thứ 2 -> Chủ Nhật)
    let gridHtml = '';

    range.days.forEach(day => {
        const dayOrders = weekOrders.filter(o => window._normalizeDateToYMD(o.deployDate) === day.dateStr);
        dayOrders.sort((a, b) => (a.code || '').localeCompare(b.code || ''));

        const colBorderClass = day.isToday
            ? 'border-primary ring-2 ring-primary/20 bg-rose-50/20 dark:bg-rose-950/10'
            : 'border-slate-200/80 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-800/40';

        const headerBgClass = day.isToday
            ? 'bg-gradient-to-r from-primary/10 to-rose-100/40 dark:from-primary/20 dark:to-rose-950/40 border-b border-primary/20'
            : 'bg-white dark:bg-slate-800 border-b border-slate-200/80 dark:border-slate-700/80';

        let cardsHtml = '';
        if (dayOrders.length === 0) {
            cardsHtml = `
                <div class="h-32 flex flex-col items-center justify-center text-slate-300 dark:text-slate-600 text-xs font-semibold border-2 border-dashed border-slate-200/70 dark:border-slate-700/70 rounded-xl p-3 text-center transition-colors">
                    <span class="material-symbols-outlined text-[22px] mb-1 opacity-40">event_busy</span>
                    <span>Không có lịch</span>
                </div>
            `;
        } else {
            dayOrders.forEach(order => {
                const currentStatus = (window.orderStatusesData || []).find(s => s.name === order.status);
                const badgeColor = currentStatus ? currentStatus.color : 'bg-slate-100 text-slate-600 border-slate-200';

                const dataStr = encodeURIComponent(JSON.stringify({
                    id: order.id, 
                    code: order.code, 
                    status: order.status, 
                    title: order.title, 
                    requester: order.requester, 
                    department: order.department, 
                    deadline: order.deadline, 
                    deployDate: order.deployDate,
                    orderDate: order.orderDate || order.createdAt,
                    category: order.category,
                    stylist: order.stylist,
                    assignedVideo: order.assignedVideo,
                    assignedPhoto: order.assignedPhoto,
                    assignedDesign: order.assignedDesign,
                    costs: order.costs || {},
                    totalCost: order.totalCost || 0,
                    note: order.note || ''
                })).replace(/'/g, '%27');

                let assigneesHtml = '';
                if (order.stylist && order.stylist !== '-') {
                    assigneesHtml += `<span class="inline-flex items-center gap-1 text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded"><span class="w-1.5 h-1.5 rounded-full bg-pink-500"></span>${order.stylist}</span>`;
                }
                if (order.assignedVideo && order.assignedVideo !== '-') {
                    assigneesHtml += `<span class="inline-flex items-center gap-1 text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded"><span class="w-1.5 h-1.5 rounded-full bg-blue-500"></span>${order.assignedVideo}</span>`;
                }
                if (order.assignedPhoto && order.assignedPhoto !== '-') {
                    assigneesHtml += `<span class="inline-flex items-center gap-1 text-[10px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>${order.assignedPhoto}</span>`;
                }

                cardsHtml += `
                    <div class="weekly-card bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 rounded-xl p-3 shadow-sm hover:shadow-md transition-all group relative cursor-pointer" onclick="openEditModal('${escapeJsStr(order.id)}')">
                        <div class="flex items-center justify-between gap-1 mb-1.5">
                            <span class="font-headline font-black text-xs text-primary hover:underline" onclick="event.stopPropagation(); openHistoryDrawer('${order.id}', '${order.code}')" title="Xem lịch sử">
                                ${order.code || '-'}
                            </span>
                            <span class="inline-flex items-center px-2 py-0.5 rounded-md text-[9px] font-extrabold border ${badgeColor} uppercase tracking-wider">
                                ${order.status || 'Chờ duyệt'}
                            </span>
                        </div>

                        <div class="text-[12px] font-bold text-slate-800 dark:text-slate-100 line-clamp-2 mb-2 leading-snug group-hover:text-primary transition-colors" title="${safeAttr(order.title || '')}">
                            ${safeAttr(order.title || 'Không có tiêu đề')}
                        </div>

                        <div class="flex items-center justify-between gap-1 mb-2">
                            <div>${getCategoryBadge(order.category)}</div>
                            ${order.note ? `<span class="text-[10px] text-slate-400 italic truncate max-w-[90px]" title="${safeAttr(order.note)}">📝 ${safeAttr(order.note)}</span>` : ''}
                        </div>

                        <div class="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-700/60 mt-1">
                            <div class="flex items-center gap-1 flex-wrap">
                                ${assigneesHtml || '<span class="text-[10px] text-slate-400">-</span>'}
                            </div>
                            <button type="button" onclick="event.stopPropagation(); window.addToGoogleCalendar('${order.id}', event)" class="p-1 rounded-lg text-slate-400 hover:text-primary hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors" title="Thêm vào Google Calendar">
                                <span class="material-symbols-outlined text-[17px]">calendar_add_on</span>
                            </button>
                        </div>
                    </div>
                `;
            });
        }

        gridHtml += `
            <div class="flex flex-col rounded-2xl border ${colBorderClass} overflow-hidden shadow-sm h-full max-h-[72vh]">
                <div class="p-3 ${headerBgClass} flex items-center justify-between shrink-0">
                    <div>
                        <div class="flex items-center gap-1.5">
                            <span class="font-headline font-black text-xs text-slate-800 dark:text-white uppercase tracking-wider">${day.dayName}</span>
                            ${day.isToday ? '<span class="bg-primary text-white text-[9px] font-extrabold px-1.5 py-0.5 rounded-md leading-none shadow-sm animate-pulse">Hôm nay</span>' : ''}
                        </div>
                        <div class="text-[11px] font-bold text-slate-400 mt-0.5">${day.dateDisplay}</div>
                    </div>
                    <span class="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded-full text-[11px] font-extrabold ${dayOrders.length > 0 ? 'bg-primary text-white shadow-sm' : 'bg-slate-200/80 dark:bg-slate-700 text-slate-500 dark:text-slate-400'}">
                        ${dayOrders.length}
                    </span>
                </div>

                <div class="flex-1 p-2 space-y-2.5 overflow-y-auto min-h-[140px]">
                    ${cardsHtml}
                </div>
            </div>
        `;
    });

    grid.innerHTML = gridHtml;
};

// --- TIỆN ÍCH LỊCH CÁ NHÂN ---

function _stripHtmlForCalendar(html) {
    if (!html) return '';
    try {
        const tmp = document.createElement('DIV');
        tmp.innerHTML = html;
        return (tmp.textContent || tmp.innerText || '').replace(/\s+/g, ' ').trim();
    } catch(e) {
        return String(html).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    }
}

window.addToGoogleCalendar = function(orderId, event) {
    if (event) event.stopPropagation();
    const order = (window.allOrdersData || []).find(o => o.id === orderId);
    if (!order) {
        showToast('Không tìm thấy đơn hàng', '', 'error');
        return;
    }

    const deployStr = window._normalizeDateToYMD(order.deployDate);
    if (!deployStr) {
        showToast('Đơn hàng chưa có ngày triển khai', 'Vui lòng cập nhật ngày triển khai trước khi thêm vào lịch', 'event_busy', 'warning');
        return;
    }

    const [y, m, d] = deployStr.split('-');
    const startDate = `${y}${m}${d}`;
    const nextD = new Date(parseInt(y, 10), parseInt(m, 10) - 1, parseInt(d, 10) + 1);
    const endStr = window._normalizeDateToYMD(nextD);
    const [ny, nm, nd] = endStr.split('-');
    const endDate = `${ny}${nm}${nd}`;

    const title = encodeURIComponent(`[${order.code || 'Đơn hàng'}] ${order.title || 'Triển khai công việc'}`);
    const contentSummary = _stripHtmlForCalendar(order.content || '').substring(0, 250);
    const details = encodeURIComponent(
        `Mã đơn: ${order.code || '-'}\n` +
        `Thể loại: ${order.category || '-'}\n` +
        `Người yêu cầu: ${order.requester || '-'}\n` +
        `Stylist: ${order.stylist || '-'}\n` +
        `Video: ${order.assignedVideo || '-'}\n` +
        `Photo: ${order.assignedPhoto || '-'}\n` +
        `Trạng thái: ${order.status || '-'}\n` +
        `Ghi chú: ${order.note || '-'}\n` +
        (contentSummary ? `Nội dung tóm tắt: ${contentSummary}...\n\n` : '\n') +
        `Link hệ thống: https://nevo.yody.ai/#orders`
    );

    const gcalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${startDate}/${endDate}&details=${details}`;
    window.open(gcalUrl, '_blank');
    showToast('Đang mở Google Calendar...', 'Hãy kiểm tra tab mới để lưu sự kiện', 'event', 'info');
};

window.exportWeeklyICS = function() {
    const offset = (typeof window.weeklyBoardWeekOffset === 'number') ? window.weeklyBoardWeekOffset : 0;
    const range = window.getWeekRange(offset);
    const weekOrders = (window.allOrdersData || []).filter(o => {
        const dStr = window._normalizeDateToYMD(o.deployDate);
        return dStr && dStr >= range.startStr && dStr <= range.endStr;
    });

    if (weekOrders.length === 0) {
        showToast('Chưa có đơn hàng nào', `Không có đơn triển khai trong tuần ${range.title} để xuất lịch`, 'event_busy', 'info');
        return;
    }

    let icsContent = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Nevo-task//Order Deployment Calendar//VI',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        `X-WR-CALNAME:Ke hoach trien khai ${range.title}`
    ];

    const pad = (n) => String(n).padStart(2, '0');
    const nowStamp = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

    weekOrders.forEach(o => {
        const deployStr = window._normalizeDateToYMD(o.deployDate);
        const [y, m, d] = deployStr.split('-').map(Number);
        const dtStart = `${y}${pad(m)}${pad(d)}`;
        const nextDay = new Date(y, m - 1, d + 1);
        const dtEnd = `${nextDay.getFullYear()}${pad(nextDay.getMonth() + 1)}${pad(nextDay.getDate())}`;

        const summary = `[${o.code || 'ORD'}] ${o.title || 'Triển khai'}`.replace(/[\\,;]/g, ' ');
        const desc = `The loai: ${o.category || '-'}\\nNguoi yeu cau: ${o.requester || '-'}\\nStylist: ${o.stylist || '-'}\\nVideo: ${o.assignedVideo || '-'}\\nPhoto: ${o.assignedPhoto || '-'}\\nTrang thai: ${o.status || '-'}\\nGhi chu: ${o.note || '-'}`.replace(/\r?\n/g, '\\n');

        icsContent.push('BEGIN:VEVENT');
        icsContent.push(`UID:order-${o.id}-${dtStart}@nevo-task.local`);
        icsContent.push(`DTSTAMP:${nowStamp}`);
        icsContent.push(`DTSTART;VALUE=DATE:${dtStart}`);
        icsContent.push(`DTEND;VALUE=DATE:${dtEnd}`);
        icsContent.push(`SUMMARY:${summary}`);
        icsContent.push(`DESCRIPTION:${desc}`);
        icsContent.push('STATUS:CONFIRMED');
        icsContent.push('END:VEVENT');
    });

    icsContent.push('END:VCALENDAR');

    const blob = new Blob([icsContent.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `ke_hoach_trien_khai_${range.startStr}_den_${range.endStr}.ics`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    const dropdown = document.getElementById('calendarSyncDropdown');
    if (dropdown) dropdown.classList.add('hidden');

    showToast('Đã xuất file .ics!', 'Mở file để đồng bộ toàn bộ đơn tuần này vào Apple Calendar / Outlook', 'download_done', 'success');
};

window.copyWeeklyScheduleText = function() {
    const offset = (typeof window.weeklyBoardWeekOffset === 'number') ? window.weeklyBoardWeekOffset : 0;
    const range = window.getWeekRange(offset);
    const weekOrders = (window.allOrdersData || []).filter(o => {
        const dStr = window._normalizeDateToYMD(o.deployDate);
        return dStr && dStr >= range.startStr && dStr <= range.endStr;
    });

    if (weekOrders.length === 0) {
        showToast('Chưa có đơn hàng nào', `Không có đơn triển khai trong tuần ${range.title}`, 'event_busy', 'info');
        return;
    }

    let text = `📅 KẾ HOẠCH TRIỂN KHAI TUẦN (${range.title})\n`;
    text += `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;

    range.days.forEach(day => {
        const dayOrders = weekOrders.filter(o => window._normalizeDateToYMD(o.deployDate) === day.dateStr);
        text += `\n📌 ${day.dayName} (${day.dateDisplay}) - ${dayOrders.length} đơn:\n`;
        if (dayOrders.length === 0) {
            text += `   (Không có lịch)\n`;
        } else {
            dayOrders.forEach((o, idx) => {
                const team = [
                    o.stylist && o.stylist !== '-' ? `Stylist: ${o.stylist}` : '',
                    o.assignedVideo && o.assignedVideo !== '-' ? `Video: ${o.assignedVideo}` : '',
                    o.assignedPhoto && o.assignedPhoto !== '-' ? `Photo: ${o.assignedPhoto}` : ''
                ].filter(Boolean).join(' | ');

                text += `   ${idx + 1}. [${o.code || 'ORD'}] ${o.title || 'Công việc'}\n`;
                text += `      • Thể loại: ${o.category || '-'} | Trạng thái: ${o.status || '-'}\n`;
                if (team) text += `      • Nhân sự: ${team}\n`;
                if (o.note) text += `      • Ghi chú: ${o.note}\n`;
            });
        }
    });

    text += `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;
    text += `Tổng cộng: ${weekOrders.length} đơn triển khai trong tuần.\n`;

    navigator.clipboard.writeText(text).then(() => {
        const dropdown = document.getElementById('calendarSyncDropdown');
        if (dropdown) dropdown.classList.add('hidden');
        showToast('Đã sao chép lịch trình tuần!', 'Nội dung đã được lưu vào bộ nhớ tạm để dán vào Zalo/Note', 'content_copy', 'success');
    }).catch(err => {
        console.error("Clipboard error:", err);
        showToast('Lỗi sao chép', 'Vui lòng thử lại', 'error');
    });
};

window.toggleCalendarSyncMenu = function(event) {
    if (event) event.stopPropagation();
    const dropdown = document.getElementById('calendarSyncDropdown');
    if (!dropdown) return;
    dropdown.classList.toggle('hidden');
};

// =========================================================================

window.computeFilteredOrders = function() {
    // Update Stats based on allOrdersData (Global Totals)
    // "Đang xử lý" = tất cả trạng thái KHÔNG PHẢI "Chờ duyệt", "Hoàn thành", "Hủy"
    let totalAll = 0, waiting = 0, processing = 0, done = 0, canceled = 0;
    let myTotal = 0, myWaiting = 0, myProcessing = 0, myDone = 0;
    const currentUserName = localStorage.getItem('nevo_user') || '';
    const terminalStatuses = ['Chờ duyệt', 'Hoàn thành', 'Hủy'];

    (window.allOrdersData || []).forEach(o => {
        const isMyOrder = o.requester === currentUserName || o.stylist === currentUserName || o.assignedVideo === currentUserName || o.assignedPhoto === currentUserName || o.assignedDesign === currentUserName;
        totalAll++;
        if (o.status === 'Chờ duyệt') waiting++;
        else if (o.status === 'Hoàn thành') done++;
        else if (o.status === 'Hủy') canceled++;
        else processing++; // Tất cả trạng thái còn lại = Đang xử lý (Đang xử lý, Triển khai, Đang sản xuất, Đang hậu kỳ, v.v.)

        if (isMyOrder) {
            myTotal++;
            if (o.status === 'Chờ duyệt') myWaiting++;
            else if (o.status === 'Hoàn thành') myDone++;
            else if (o.status !== 'Hủy') myProcessing++; // Tương tự cho "Đơn của tôi"
        }
    });

    const activeTab = document.querySelector('.quick-filter-tabs button.active')?.id || 'tab-all';
    
    // Update KPI badges (Thống kê tổng)
    if (activeTab === 'tab-my') {
        if (document.getElementById('statTotal')) document.getElementById('statTotal').textContent = myTotal;
        if (document.getElementById('statPending')) document.getElementById('statPending').textContent = myWaiting;
        if (document.getElementById('statProcessing')) document.getElementById('statProcessing').textContent = myProcessing;
        if (document.getElementById('statCompleted')) document.getElementById('statCompleted').textContent = myDone;
    } else {
        if (document.getElementById('statTotal')) document.getElementById('statTotal').textContent = totalAll;
        if (document.getElementById('statPending')) document.getElementById('statPending').textContent = waiting;
        if (document.getElementById('statProcessing')) document.getElementById('statProcessing').textContent = processing;
        if (document.getElementById('statCompleted')) document.getElementById('statCompleted').textContent = done;
    }

    // Đọc các giá trị lọc từ DOM MỘT LẦN trước vòng lặp (tránh query DOM cho từng đơn hàng)
    const qSearch = document.getElementById('filterSearch')?.value.trim().toLowerCase() || '';
    const qStatus = document.getElementById('filterStatus')?.value || '';
    const activeColumnTextFilters = [];
    document.querySelectorAll('.column-filter').forEach(input => {
        const key = input.dataset.column;
        const val = input.value.trim().toLowerCase();
        if (val && key) activeColumnTextFilters.push({ key, val });
    });
    const columnFilterKeys = Object.keys(columnFilters);

    // Filter
    let filtered = (window.allOrdersData || []).filter(data => {
        // Active Tab Filter (My Jobs)
        if (activeTab === 'tab-my') {
            const isRelated = data.requester === currentUserName || data.stylist === currentUserName || data.assignedVideo === currentUserName || data.assignedPhoto === currentUserName || data.assignedDesign === currentUserName;
            if (!isRelated) return false;
        }

        // Search Input (Global Title/Code)
        if (qSearch) {
            const code = (data.code || '').toLowerCase();
            const title = (data.title || '').toLowerCase();
            const requester = (data.requester || '').toLowerCase();
            const category = (data.category || '').toLowerCase();
            if (!code.includes(qSearch) && !title.includes(qSearch) && !requester.includes(qSearch) && !category.includes(qSearch)) return false;
        }

        // Quick Status Filter
        if (qStatus && data.status !== qStatus) return false;

        // Column-specific Text Filters (From Filter Row inputs)
        for (const { key, val } of activeColumnTextFilters) {
            const itemVal = String(data[key] || '').toLowerCase();
            if (!itemVal.includes(val)) return false;
        }

        // Multi-select and Date-range Filters
        const matchColumns = columnFilterKeys.every(key => {
            const filterVal = columnFilters[key];
            
            // Check for date range
            if (key.endsWith('_start') || key.endsWith('_end')) {
                const baseKey = key.replace('_start', '').replace('_end', '');
                const startVal = columnFilters[baseKey + '_start'];
                const endVal = columnFilters[baseKey + '_end'];
                
                // Lấy giá trị ngày từ data, fallback orderDate → createdAt
                let itemDateStr = data[baseKey];
                if (!itemDateStr && baseKey === 'orderDate') {
                    itemDateStr = data['createdAt'];
                }
                if (!itemDateStr) return false;
                
                // Parse ngày: xử lý Firestore Timestamp, seconds, hoặc string với _normalizeDateToYMD
                let ymd = window._normalizeDateToYMD ? window._normalizeDateToYMD(itemDateStr) : '';
                if (!ymd) {
                    let dDate = itemDateStr.toDate ? itemDateStr.toDate() : (itemDateStr.seconds ? new Date(itemDateStr.seconds * 1000) : new Date(itemDateStr));
                    if (!isNaN(dDate.getTime()) && window._normalizeDateToYMD) {
                        ymd = window._normalizeDateToYMD(dDate);
                    }
                }
                if (!ymd) return false;
                
                if (startVal && ymd < startVal) return false;
                if (endVal && ymd > endVal) return false;
                return true;
            }

            // String text filter check (for Mã đơn, Nội dung, Ghi chú, Số tiền)
            if (typeof filterVal === 'string' && filterVal.trim() !== '') {
                const needle = filterVal.trim().toLowerCase();
                if (key === 'title') {
                    const hay = `${data.title || ''} ${(data.content || '').replace(/<[^>]*>/g, ' ')}`.toLowerCase();
                    return hay.includes(needle);
                }
                if (key === 'totalCost') {
                    const cleanNeedle = needle.replace(/[^\d]/g, '');
                    const costStr = String(parseCurrencyNumber(data.totalCost || 0));
                    const fmtStr = window.formatCurrency(data.totalCost || 0).toLowerCase();
                    return (cleanNeedle && costStr.includes(cleanNeedle)) || fmtStr.includes(needle);
                }
                return String(data[key] || '').toLowerCase().includes(needle);
            }

            // Normal multi-select array check
            if (Array.isArray(filterVal) && filterVal.length > 0) {
                const itemVal = data[key] || '-';
                return filterVal.includes(itemVal);
            }
            return true;
        });

        return matchColumns;
    });

    // Sorting
    if (sortConfig.key) {
        filtered.sort((a, b) => {
            let valA = sortConfig.key === 'orderDate' ? (a.orderDate || a.createdAt) : a[sortConfig.key];
            let valB = sortConfig.key === 'orderDate' ? (b.orderDate || b.createdAt) : b[sortConfig.key];

            if (sortConfig.key === 'totalCost') {
                const numA = parseCurrencyNumber(valA);
                const numB = parseCurrencyNumber(valB);
                return sortConfig.direction === 'asc' ? numA - numB : numB - numA;
            }

            // Normalize values for date sorting
            if (['createdAt', 'orderDate', 'deployDate', 'deadline'].includes(sortConfig.key)) {
                const timeA = toEpochMs(valA);
                const timeB = toEpochMs(valB);
                return sortConfig.direction === 'asc' ? timeA - timeB : timeB - timeA;
            }

            valA = String(valA || '').toLowerCase();
            valB = String(valB || '').toLowerCase();

            return sortConfig.direction === 'asc'
                ? valA.localeCompare(valB, 'vi')
                : valB.localeCompare(valA, 'vi');
        });
    }

    // Save filtered results for Excel Export
    window.currentFilteredOrders = filtered;
    return { filtered, activeTab, totalAll, myTotal, currentUserName };
};

window.renderOrdersTable = function() {
    const tbodyFull = document.getElementById('ordersTableBody');
    if (!tbodyFull) return;

    const { filtered, activeTab, totalAll, myTotal, currentUserName } = window.computeFilteredOrders();

    // === THỐNG KÊ KẾT QUẢ LỌC ===
    const isFilterActive = filtered.length !== (activeTab === 'tab-my' ? (window.allOrdersData || []).filter(o => {
        return o.requester === currentUserName || o.stylist === currentUserName || o.assignedVideo === currentUserName || o.assignedPhoto === currentUserName || o.assignedDesign === currentUserName;
    }).length : (window.allOrdersData || []).length);
    
    const filteredStatsBar = document.getElementById('filteredStatsBar');
    if (filteredStatsBar) {
        if (isFilterActive) {
            // Đếm thống kê trên tập filtered
            let fTotal = filtered.length;
            let fWaiting = 0, fProcessing = 0, fDone = 0, fCanceled = 0;
            const fStatusCounts = {}; // Đếm chi tiết theo từng trạng thái
            filtered.forEach(o => {
                const st = o.status || 'Không xác định';
                fStatusCounts[st] = (fStatusCounts[st] || 0) + 1;
                if (st === 'Chờ duyệt') fWaiting++;
                else if (st === 'Hoàn thành') fDone++;
                else if (st === 'Hủy') fCanceled++;
                else fProcessing++;
            });

            // Build chi tiết từng trạng thái
            let statusDetailsHtml = '';
            const statusOrder = window.orderStatusesData || [];
            if (statusOrder.length > 0) {
                statusOrder.forEach(s => {
                    const count = fStatusCounts[s.name] || 0;
                    if (count > 0) {
                        const badgeColor = s.color || 'bg-slate-100 text-slate-600 border-slate-200';
                        statusDetailsHtml += `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border ${badgeColor} shadow-sm">${s.name} <span class="bg-white/80 text-slate-700 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold">${count}</span></span>`;
                    }
                });
            } else {
                // Fallback nếu chưa load orderStatusesData
                Object.entries(fStatusCounts).forEach(([name, count]) => {
                    statusDetailsHtml += `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border bg-slate-100 text-slate-600 border-slate-200 shadow-sm">${name} <span class="bg-white/80 text-slate-700 px-1.5 py-0.5 rounded-md text-[10px] font-extrabold">${count}</span></span>`;
                });
            }

            filteredStatsBar.innerHTML = `
                <div class="flex items-center gap-3 flex-wrap">
                    <div class="flex items-center gap-2">
                        <span class="material-symbols-outlined text-[18px] text-primary">filter_list</span>
                        <span class="text-[11px] font-bold text-slate-500 uppercase tracking-widest">Kết quả lọc:</span>
                        <span class="text-lg font-extrabold text-primary font-headline">${fTotal}</span>
                        <span class="text-[11px] font-bold text-slate-400">/ ${activeTab === 'tab-my' ? myTotal : totalAll} đơn</span>
                    </div>
                    <div class="h-5 w-px bg-slate-200 mx-1"></div>
                    <div class="flex items-center gap-1.5 flex-wrap">
                        ${statusDetailsHtml}
                    </div>
                </div>
            `;
            filteredStatsBar.classList.remove('hidden');
        } else {
            filteredStatsBar.classList.add('hidden');
            filteredStatsBar.innerHTML = '';
        }
    }

    // Set Sort Icons visually in Headers
    document.querySelectorAll('.sort-icon').forEach(icon => {
        const headerKey = icon.closest('th')?.getAttribute('onclick')?.match(/'([^']+)'/)?.[1];
        if (headerKey === sortConfig.key) {
            icon.textContent = sortConfig.direction === 'asc' ? 'arrow_upward' : 'arrow_downward';
            icon.classList.add('active');
        } else {
            icon.textContent = 'unfold_more';
            icon.classList.remove('active');
        }
    });

    // Pagination
    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage);
    const startIdx = currentTablePage * itemsPerPage;
    const pagedData = filtered.slice(startIdx, startIdx + itemsPerPage);

    // Update table info text (both legacy and current DOM ID)
    const infoLabel = `Hiển thị ${pagedData.length}/${totalItems} đơn (Tổng: ${window.allOrdersData.length})`;
    const counterEleTop = document.getElementById('tableCountInfo');
    if (counterEleTop) counterEleTop.textContent = infoLabel;
    const summaryTopEl = document.getElementById('tableResultsSummaryTop');
    if (summaryTopEl && window.currentOrdersView === 'table') summaryTopEl.textContent = infoLabel;

    if (pagedData.length === 0) {
        tbodyFull.innerHTML = `<tr><td colspan="16" class="px-6 py-12 text-center text-slate-400 font-medium bg-slate-50/50">Không tìm thấy đơn hàng nào khớp với bộ lọc.</td></tr>`;
        updatePaginationUI(0);
        return;
    }

    // --- GROUPING LOGIC ---
    let currentGroupValue = null;
    const isGroupingActive = typeof isManualSortActive !== 'undefined' ? (isManualSortActive && !!sortConfig.key) : false; 
    
    let fullHtml = '';
    
    // Pre-calculate group counts for filtered set
    const groupCounts = {};
    if (isGroupingActive) {
        filtered.forEach(item => {
            const gv = getNormalizedGroupValue(item, sortConfig.key);
            groupCounts[gv] = (groupCounts[gv] || 0) + 1;
        });
    }

    // Bảng tra cứu nhanh (O(1)) thay cho .find() lặp lại trên từng dòng
    const userByName = new Map();
    (window.allUsersData || []).forEach(u => { if (u && u.name && !userByName.has(u.name)) userByName.set(u.name, u); });
    const statusByName = new Map();
    (window.orderStatusesData || []).forEach(st => { if (st && st.name && !statusByName.has(st.name)) statusByName.set(st.name, st); });

    pagedData.forEach((data) => {
        // Check for group header
        if (isGroupingActive) {
            const groupValue = getNormalizedGroupValue(data, sortConfig.key);
            if (groupValue !== currentGroupValue) {
                currentGroupValue = groupValue;
                const headerText = formatGroupValue(data[sortConfig.key], sortConfig.key);
                const count = groupCounts[groupValue];
                const icon = getGroupIcon(sortConfig.key);
                fullHtml += `
                    <tr class="group-header-row">
                        <td colspan="16">
                            <div class="group-header-content">
                                <span class="material-symbols-outlined text-[16px] text-slate-400">${icon}</span>
                                <span>${headerText}</span>
                                <span class="group-badge">${count} đơn</span>
                            </div>
                        </td>
                    </tr>`;
            }
        }

        const initials = (data.requester || 'NV').split(' ').map(x => x[0]).join('').toUpperCase().substring(0, 2);
        
        // Custom dates rendering
        const orderText = formatDateDisplay(data.orderDate || data.createdAt);
        const deployText = formatDateDisplay(data.deployDate);
        const deadlineText = formatDateDisplay(data.deadline);

        const currentStatus = statusByName.get(data.status);
        const badgeClasses = currentStatus ? currentStatus.color : 'bg-slate-100 text-slate-600 border-slate-200';
        const statusBadgeFull = `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeClasses} uppercase tracking-wider shadow-sm">${data.status || 'Chờ duyệt'}</span>`;
        
        const dataStr = encodeURIComponent(JSON.stringify({
            id: data.id, 
            code: data.code, 
            status: data.status, 
            title: data.title, 
            requester: data.requester, 
            department: data.department, 
            deadline: data.deadline, 
            deployDate: data.deployDate,
            orderDate: data.orderDate || data.createdAt,
            category: data.category,
            stylist: data.stylist,
            assignedVideo: data.assignedVideo,
            assignedPhoto: data.assignedPhoto,
            assignedDesign: data.assignedDesign,
            costs: data.costs || {},
            totalCost: data.totalCost || 0,
            note: data.note || ''
        })).replace(/'/g, '%27');

        // Function to get user badge (XSS-safe)
        const getUserBadge = (name) => {
            if (!name || name === '-') return '<span class="text-slate-400">-</span>';
            const u = userByName.get(name);
            const roleClass = u ? `badge-${escapeHtml(u.role || 'default')}` : 'badge-default';
            return `<span class="name-badge ${roleClass} cursor-help" 
                onmouseenter="window.showUserTooltip(event, '${escapeJsStr(name)}')" 
                onmouseleave="window.hidePremiumTooltip()">${escapeHtml(name)}</span>`;
        };

        // Function to get row background color based on status
        const getRowBgClass = (status) => {
            const s = String(status || '').toLowerCase();
            if (s.includes('hoàn thành')) return 'bg-emerald-50/30 hover:bg-emerald-50/60';
            if (s.includes('đang xử lý') || s.includes('triển khai')) return 'bg-blue-50/30 hover:bg-blue-50/60';
            if (s.includes('chờ duyệt') || s.includes('tạm dừng')) return 'bg-amber-50/30 hover:bg-amber-50/60';
            if (s.includes('hủy')) return 'bg-rose-50/30 hover:bg-rose-50/60';
            return 'bg-white hover:bg-slate-50/80';
        };

        const rowBgClass = getRowBgClass(data.status);
        
        fullHtml += `
                <tr data-order-id="${data.id}" class="${rowBgClass} transition-colors group relative border-b border-slate-100/50">
                    <td class="font-headline font-bold text-[13px] text-primary col-code pl-4 cursor-pointer hover:underline decoration-2 underline-offset-4" onclick="openHistoryDrawer('${data.id}', '${data.code}')">
                        <div class="flex items-center gap-1.5">
                            <span class="material-symbols-outlined text-[14px] opacity-0 group-hover:opacity-100 transition-opacity">history</span>
                            ${data.code || '-'}
                        </div>
                    </td>
                    <td class="${checkPermission('requester') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('requester') ? `onclick="startInlineEdit(this, '${dataStr}', 'requester')"` : ''}>
                        <div class="display-val flex items-center gap-2">
                            <div class="h-6 w-6 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold text-[10px]">${initials}</div>
                            <div class="text-[13px] font-semibold text-on-surface">${getUserBadge(data.requester)}</div>
                        </div>
                    </td>
                    <td class="text-[12px] font-medium text-slate-500 ${checkPermission('department') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('department') ? `onclick="startInlineEdit(this, '${dataStr}', 'department')"` : ''}>
                        <span class="display-val">${data.department || '-'}</span>
                    </td>
                    <td class="text-[12px] font-semibold text-slate-600 ${checkPermission('category') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('category') ? `onclick="startInlineEdit(this, '${dataStr}', 'category')"` : ''}>
                        <span class="display-val">${getCategoryBadge(data.category)}</span>
                    </td>
                    <td class="max-w-[200px] ${checkPermission('title') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" 
                        ${checkPermission('title') ? `onclick="openEditModal('${escapeJsStr(data.id)}')"` : ''}
                        onmouseenter="window.showOrderTooltip(event, '${escapeJsStr(data.id)}')"
                        onmouseleave="window.hidePremiumTooltip()">
                        <div class="display-val">
                            <div class="text-[13px] font-bold text-slate-700 truncate">${safeAttr(data.title || '-')}</div>
                            <div class="text-[11px] font-normal text-slate-500 truncate mt-0.5">${safeAttr((data.content || '').replace(/<[^>]*>/g, ' '))}</div>
                        </div>
                    </td>
                    <td class="text-[12px] text-slate-500 italic ${checkPermission('note') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('note') ? `onclick="startInlineEdit(this, '${dataStr}', 'note')"` : ''}>
                        <span class="display-val truncate max-w-[150px] inline-block">${safeAttr(data.note || '-')}</span>
                    </td>
                    <td class="text-[11px] text-slate-500 font-bold ${checkPermission('orderDate') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('orderDate') ? `onclick="startInlineEdit(this, '${dataStr}', 'orderDate')"` : ''}>
                        <div class="display-val">${escapeHtml(orderText)}</div>
                    </td>
                    <td class="text-[11px] text-slate-500 font-bold ${checkPermission('deployDate') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all group/deploy" ${checkPermission('deployDate') ? `onclick="startInlineEdit(this, '${dataStr}', 'deployDate')"` : ''}>
                        <div class="display-val flex items-center justify-between gap-1">
                            <span>${escapeHtml(deployText)}</span>
                            ${data.deployDate ? `<button type="button" onclick="event.stopPropagation(); window.addToGoogleCalendar('${escapeJsStr(data.id)}', event)" title="Thêm vào Google Calendar" class="opacity-0 group-hover/deploy:opacity-100 p-0.5 hover:bg-rose-50 text-slate-400 hover:text-primary rounded transition-all"><span class="material-symbols-outlined text-[15px]">event</span></button>` : ''}
                        </div>
                    </td>
                    <td class="text-[12px] font-bold text-primary ${checkPermission('deadline') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('deadline') ? `onclick="startInlineEdit(this, '${dataStr}', 'deadline')"` : ''}>
                        <div class="display-val">${escapeHtml(deadlineText)}</div>
                    </td>
                    <td class="${checkPermission('status') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('status') ? `onclick="startInlineEdit(this, '${dataStr}', 'status')"` : ''}>
                        <div class="display-val">${statusBadgeFull}</div>
                    </td>
                    <td class="${checkPermission('costs') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} text-[12px] font-bold text-emerald-600 transition-all text-right pr-4" onclick="${checkPermission('costs') ? `openCostModal('${dataStr}')` : ''}">
                        <span class="display-val">${window.formatCurrency(data.totalCost || 0)}</span>
                    </td>
                    <td class="text-[12px] font-medium text-slate-600 ${checkPermission('stylist') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('stylist') ? `onclick="startInlineEdit(this, '${dataStr}', 'stylist')"` : ''}>
                        <div class="display-val">${getUserBadge(data.stylist)}</div>
                    </td>
                    <td class="text-[12px] font-medium text-slate-600 ${checkPermission('assignedVideo') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('assignedVideo') ? `onclick="startInlineEdit(this, '${dataStr}', 'assignedVideo')"` : ''}>
                        <div class="display-val">${getUserBadge(data.assignedVideo)}</div>
                    </td>
                    <td class="text-[12px] font-medium text-slate-600 ${checkPermission('assignedPhoto') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('assignedPhoto') ? `onclick="startInlineEdit(this, '${dataStr}', 'assignedPhoto')"` : ''}>
                        <div class="display-val">${getUserBadge(data.assignedPhoto)}</div>
                    </td>
                    <td class="text-[12px] font-medium text-slate-600 ${checkPermission('assignedDesign') ? 'cursor-pointer hover:bg-slate-100/50' : 'cursor-default'} transition-all" ${checkPermission('assignedDesign') ? `onclick="startInlineEdit(this, '${dataStr}', 'assignedDesign')"` : ''}>
                        <div class="display-val">${getUserBadge(data.assignedDesign)}</div>
                    </td>
                    <td class="text-right">
                        <div class="flex items-center justify-end gap-1">
                            ${checkPermission('orders_edit_any') ? `<button onclick="openEditModal('${escapeJsStr(data.id)}')" class="p-1.5 hover:bg-slate-100 rounded-full hover:text-primary transition-all"><span class="material-symbols-outlined text-[18px]">edit</span></button>` : ''}
                            ${checkPermission('delete') ? `<button onclick="deleteOrder('${data.id}', '${data.code}')" class="p-1.5 hover:bg-red-50 rounded-full hover:text-red-600 transition-all"><span class="material-symbols-outlined text-[18px]">delete</span></button>` : ''}
                        </div>
                    </td>
                </tr>`;
    });
    tbodyFull.innerHTML = fullHtml;
    updatePaginationUI(totalPages);
};

function updatePaginationUI(totalPages) {
    const container = document.querySelector('.p-4.md\\:p-6.border-t.border-slate-100');
    if (!container) return;

    if (totalPages <= 1) {
        container.innerHTML = `<div class="text-xs text-slate-400 font-medium tracking-wide w-full text-center">Đang hiển thị trang duy nhất</div>`;
        return;
    }

    let html = `<div class="flex items-center justify-between w-full">
        <div class="text-xs font-bold text-slate-500 uppercase tracking-widest">Trang ${currentTablePage + 1} / ${totalPages}</div>
        <div class="flex gap-1.5">
            <button onclick="changePage(${currentTablePage - 1})" class="pagination-btn" ${currentTablePage === 0 ? 'disabled' : ''}>Trước</button>`;
    
    let startPage = Math.max(0, currentTablePage - 2);
    let endPage = Math.min(totalPages, startPage + 5);
    if (endPage === totalPages) startPage = Math.max(0, endPage - 5);

    for (let i = startPage; i < endPage; i++) {
        html += `<button onclick="changePage(${i})" class="pagination-btn ${i === currentTablePage ? 'active' : ''}">${i + 1}</button>`;
    }

    html += `<button onclick="changePage(${currentTablePage + 1})" class="pagination-btn" ${currentTablePage === totalPages - 1 ? 'disabled' : ''}>Sau</button>
        </div>
    </div>`;
    container.innerHTML = html;
}

window.changePage = function(p) {
    currentTablePage = p;
    window.renderOrdersTable();
    document.getElementById('mainOrdersTable').scrollIntoView({ behavior: 'smooth' });
};

window.renderDashboardTable = function() {
    const tbodyDash = document.getElementById('dashboardOrdersTableBody');
    if (!tbodyDash) return;
    
    const allOrders = window.allOrdersData || [];
    
    // --- Calculate Stats ---
    const total = allOrders.length;
    const completed = allOrders.filter(o => o.status === 'Hoàn thành').length;
    const cancelled = allOrders.filter(o => o.status === 'Hủy').length;
    const pending = total - completed - cancelled;
    
    // Update Stats UI
    if (document.getElementById('dash-total-orders')) document.getElementById('dash-total-orders').textContent = total.toLocaleString();
    if (document.getElementById('dash-pending-orders')) document.getElementById('dash-pending-orders').textContent = pending.toLocaleString();
    if (document.getElementById('dash-completed-orders')) document.getElementById('dash-completed-orders').textContent = completed.toLocaleString();
    
    // Deadline Rate (UTC+7 local calendar day comparison)
    if (document.getElementById('dash-deadline-rate')) {
        const completedOrders = allOrders.filter(o => o.status === 'Hoàn thành');
        const onTimeOrders = completedOrders.filter(o => isCompletedOnTimeLocal(o.deadline, o.completedAt || o.updatedAt));
        const rate = completedOrders.length > 0 ? Math.round((onTimeOrders.length / completedOrders.length) * 100) : 0;
        document.getElementById('dash-deadline-rate').textContent = completedOrders.length > 0 ? (rate > 90 ? `Tuyệt vời (${rate}%)` : rate + '%') : '--';
    }

    // --- Material Distribution ---
    if (document.getElementById('dash-material-total')) {
        document.getElementById('dash-material-total').textContent = total >= 1000 ? (total/1000).toFixed(1) + 'K' : total;
    }
    
    const categories = {};
    allOrders.forEach(o => {
        const cat = o.category && o.category !== '-' ? o.category : 'Khác';
        categories[cat] = (categories[cat] || 0) + 1;
    });
    
    const dashMaterialList = document.getElementById('dash-material-list');
    if (dashMaterialList) {
        let materialHtml = '';
        const sortedCats = Object.entries(categories).sort((a,b) => b[1] - a[1]);
        
        sortedCats.forEach(([cat, count]) => {
            const percent = total > 0 ? Math.round((count / total) * 100) : 0;
            let icon = 'category';
            const lowerCat = cat.toLowerCase();
            if(lowerCat.includes('video')) icon = 'movie';
            else if(lowerCat.includes('hình ảnh') || lowerCat.includes('photo')) icon = 'image';
            else if(lowerCat.includes('design') || lowerCat.includes('thiết kế')) icon = 'draw';
            else if(lowerCat.includes('khác')) icon = 'more_horiz';

            materialHtml += `
            <div class="flex justify-between items-center bg-white/10 p-3 rounded-lg backdrop-blur-sm mb-3 last:mb-0">
                <div class="flex items-center gap-3">
                    <span class="material-symbols-outlined">${icon}</span>
                    <span class="font-semibold text-sm">${cat}</span>
                </div>
                <span class="font-headline font-bold">${percent}% <span class="text-[10px] font-normal opacity-60 ml-1">(${count})</span></span>
            </div>
            `;
        });
        dashMaterialList.innerHTML = materialHtml;
    }

    // --- Weekly Orders Chart ---
    const now = new Date();
    const dayOfWeek = now.getDay() === 0 ? 6 : now.getDay() - 1; // 0 = Monday
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - dayOfWeek);
    startOfWeek.setHours(0,0,0,0);
    
    const weekCountsTotal = [0, 0, 0, 0, 0, 0, 0];
    const weekCountsCompleted = [0, 0, 0, 0, 0, 0, 0];
    
    allOrders.forEach(o => {
        const dateStr = o.createdAt?.seconds ? new Date(o.createdAt.seconds * 1000) : new Date(o.createdAt);
        if (dateStr >= startOfWeek) {
            const diffTime = dateStr.getTime() - startOfWeek.getTime();
            const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
            if (diffDays >= 0 && diffDays <= 6) {
                weekCountsTotal[diffDays]++;
                if (o.status === 'Hoàn thành') {
                    weekCountsCompleted[diffDays]++;
                }
            }
        }
    });
    
    const maxCount = Math.max(...weekCountsTotal, 1);
    const chartDays = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
    const chartContainer = document.getElementById('dash-weekly-chart');
    
    if (chartContainer) {
        let chartHtml = '';
        weekCountsTotal.forEach((totalCount, idx) => {
            const compCount = weekCountsCompleted[idx];
            const heightTotal = Math.round((totalCount / maxCount) * 100);
            const heightComp = Math.round((compCount / maxCount) * 100);
            const isToday = idx === dayOfWeek;
            
            chartHtml += `
            <div class="flex flex-col items-center flex-1">
                <div class="w-full bg-slate-100 rounded-t-lg relative group h-40" title="Tổng: ${totalCount} | Xong: ${compCount}">
                    <div class="absolute bottom-0 w-full bg-primary/20 rounded-t-lg transition-all group-hover:bg-primary/30" style="height: ${heightTotal}%"></div>
                    <div class="absolute bottom-0 w-full ${isToday ? 'bg-primary-container shadow-lg' : 'bg-primary/60'} rounded-t-lg transition-all group-hover:bg-primary" style="height: ${heightComp}%"></div>
                </div>
                <span class="mt-3 text-xs ${isToday ? 'font-bold text-on-surface' : 'font-semibold text-on-surface-variant'}">${chartDays[idx]}</span>
            </div>
            `;
        });
        chartContainer.innerHTML = chartHtml;
    }

    // --- Render Latest Orders Table ---
    if (allOrders.length === 0) {
        tbodyDash.innerHTML = '<tr><td colspan="6" class="px-6 py-8 text-center text-slate-400">Chưa có đơn hàng nào trực tuyến.</td></tr>';
        return;
    }
    
    let dashHtml = '';
    const latestOrders = [...allOrders].sort((a, b) => toEpochMs(b.createdAt) - toEpochMs(a.createdAt)).slice(0, 10);

    latestOrders.forEach((data) => {
        const currentStatus = (window.orderStatusesData || []).find(s => s.name === data.status);
        const badgeClasses = currentStatus ? currentStatus.color : 'bg-surface-container-highest text-on-secondary-container';
        const statusBadgeDash = `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeClasses} uppercase">${escapeHtml(data.status || 'Chờ duyệt')}</span>`;
        
        const ymd = toLocalYMD(data.orderDate || data.createdAt);
        const orderDateStr = ymd ? ymd.split('-').reverse().join('/') : '-';

        dashHtml += `
            <tr class="hover:bg-surface-container-low transition-colors cursor-pointer" onclick="navigateTo('orders')">
                <td class="py-4 font-mono font-semibold text-primary text-sm hover:underline cursor-pointer" onclick="event.stopPropagation(); window.openHistoryDrawer('${escapeJsStr(data.id)}', '${escapeJsStr(data.code || '')}')">${escapeHtml(data.code || '-')}</td>
                <td class="py-4 text-xs font-medium text-slate-500">${escapeHtml(orderDateStr)}</td>
                <td class="py-4 font-medium text-sm text-slate-700">${escapeHtml(data.requester || '-')}</td>
                <td class="py-4 text-sm text-slate-600">${escapeHtml(data.category || '-')}</td>
                <td class="py-4 text-on-surface-variant text-[13px] font-bold truncate max-w-[200px]">${escapeHtml(data.title || '-')}</td>
                <td class="py-4 text-right">${statusBadgeDash}</td>
            </tr>`;
    });
    tbodyDash.innerHTML = dashHtml;
    
    // Also update recent activity if on dashboard
    if (window.renderRecentActivity) window.renderRecentActivity();
};

window.logActivity = async function(type, title, description, orderId = null, orderCode = null) {
    if (!db) return;
    try {
        const user = localStorage.getItem('nevo_user') || 'Hệ thống';
        await addDoc(collection(db, "activities"), {
            type: type, // 'create', 'update', 'delete', 'system'
            title: title,
            description: description,
            user: user,
            orderId: orderId,
            orderCode: orderCode,
            createdAt: serverTimestamp()
        });
    } catch (e) {
        console.error("Error logging activity:", e);
    }
};

window.renderRecentActivity = function() {
    const container = document.getElementById('dashboardRecentActivity');
    if (!container) return;
    
    const activities = window.allActivitiesData || [];
    if (activities.length === 0) {
        container.innerHTML = '<p class="text-center text-slate-400 text-xs py-4 italic">Chưa có hoạt động nào được ghi lại.</p>';
        return;
    }

    const timeSince = (date) => {
        if (!date) return 'Vừa xong';
        const seconds = Math.floor((new Date() - (date.toDate ? date.toDate() : new Date(date))) / 1000);
        if (seconds < 60) return 'Vừa xong';
        const minutes = Math.floor(seconds / 60);
        if (minutes < 60) return minutes + ' phút trước';
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return hours + ' giờ trước';
        const days = Math.floor(hours / 24);
        return days + ' ngày trước';
    };

    const getIconClass = (type) => {
        switch(type) {
            case 'create': return 'bg-primary';
            case 'update': return 'bg-secondary';
            case 'delete': return 'bg-error';
            default: return 'bg-tertiary';
        }
    };

    let html = '';
    activities.slice(0, 10).forEach(act => {
        const iconClass = getIconClass(act.type);
        html += `
            <div class="flex gap-4 group">
                <div class="mt-1 w-2 h-2 rounded-full ${iconClass} flex-shrink-0"></div>
                <div>
                    <p class="text-sm font-semibold group-hover:text-primary transition-colors cursor-pointer" onclick="${act.orderId ? `window.openHistoryDrawer('${escapeJsStr(act.orderId)}', '${escapeJsStr(act.orderCode || '')}')` : ''}">${escapeHtml(act.title || '')}</p>
                    <p class="text-xs text-on-surface-variant mb-1">${escapeHtml(act.description || '')}</p>
                    <div class="flex items-center gap-2">
                        <span class="text-[10px] font-bold text-slate-400">${escapeHtml(timeSince(act.createdAt))}</span>
                        <span class="text-[10px] font-medium text-slate-300">•</span>
                        <span class="text-[10px] font-bold text-slate-400">${escapeHtml(act.user || '')}</span>
                    </div>
                </div>
            </div>`;
    });
    container.innerHTML = html;
};

window.updateDashboardStats = window.renderDashboardTable;

window.deleteOrder = async function(id, code) {
    if (!checkPermission('delete')) {
        showToast('Từ chối!', 'Bạn không có quyền xóa đơn hàng.', 'block', 'error');
        return;
    }
    if (confirm('Bạn có chắc chắn muốn xóa đơn hàng ' + code + ' không? Thao tác này không thể hoàn tác.')) {
        try {
            await deleteDoc(doc(db, "orders", id));
            showToast('Thành công!', 'Đã xóa đơn hàng ' + code + '.', 'delete', 'error');
            
            // LOG ACTIVITY
            if (window.logActivity) {
                window.logActivity('delete', `Xóa đơn hàng ${code}`, `Đơn hàng ${code} đã bị xóa khỏi hệ thống.`);
            }
        } catch (error) {
            console.error("Lỗi xóa đơn:", error);
            showToast('Lỗi!', 'Không thể xóa đơn hàng.', 'error', 'error');
        }
    }
};

// Nhận: orderId (chuỗi), chuỗi JSON đã encodeURIComponent (tương thích cũ) hoặc object đơn hàng.
// Luôn ưu tiên bản ghi mới nhất từ window.allOrdersData.
window.openEditModal = async function(orderRef) {
    if (!checkPermission('orders_edit_any')) {
        showToast('Từ chối!', 'Bạn không có quyền chỉnh sửa đơn hàng.', 'block', 'error');
        return;
    }
    let parsedData = null;
    let targetId = '';
    if (orderRef && typeof orderRef === 'object') {
        parsedData = orderRef;
        targetId = orderRef.id;
    } else if (typeof orderRef === 'string') {
        let decoded = orderRef;
        try { decoded = decodeURIComponent(orderRef); } catch (e) { decoded = orderRef; }
        if (decoded.trim().startsWith('{')) {
            try { parsedData = JSON.parse(decoded); targetId = parsedData.id; } catch (e) { parsedData = null; }
        } else {
            targetId = decoded.trim();
        }
    }
    const liveOrder = (window.allOrdersData || []).find(o => o.id === targetId);
    const data = liveOrder || parsedData;
    if (!data || !data.id) {
        showToast('Lỗi!', 'Không tìm thấy dữ liệu đơn hàng để chỉnh sửa.', 'error', 'error');
        return;
    }
    
    document.getElementById('editOrderId').value = data.id;
    document.getElementById('editOrderCode').value = data.code || '';
    document.getElementById('editModalHeaderId').textContent = data.code || ('#' + data.id.substring(0,8));
    document.getElementById('editOrderStatus').value = data.status || 'Chờ duyệt';
    document.getElementById('editOrderTitle').value = data.title || '';
    document.getElementById('editOrderRequester').value = data.requester || '';
    document.getElementById('editOrderDeadline').value = toLocalYMD(data.deadline) || '';
    document.getElementById('editOrderDeployDate').value = toLocalYMD(data.deployDate) || '';
    
    let allowedEditCats = window.orderCategoriesData ? [...window.orderCategoriesData] : [];
    if (typeof window.checkOrderWindowOpen === 'function') {
        const result = await window.checkOrderWindowOpen();
        if (result && !result.allowed) {
            allowedEditCats = [];
        } else if (result && result.openCategories && !result.openCategories.includes('all')) {
            allowedEditCats = allowedEditCats.filter(c => result.openCategories.includes(c.name) || c.name === data.category);
        }
    }
    if (data.category && !allowedEditCats.some(c => c.name === data.category)) {
        allowedEditCats.push({ name: data.category });
    }
    populateDropdown('editOrderCategory', allowedEditCats, '- Chọn thể loại -');
    
    document.getElementById('editOrderCategory').value = data.category || 'Video';
    document.getElementById('editOrderStylist').value = data.stylist || '';
    document.getElementById('editOrderVideo').value = data.assignedVideo || '';
    document.getElementById('editOrderPhoto').value = data.assignedPhoto || '';
    document.getElementById('editOrderDesign').value = data.assignedDesign || '';
    const rawContent = data.content || '';
    document.getElementById('editOrderContent').innerHTML = typeof window.linkifyHTML === 'function'
        ? window.linkifyHTML(rawContent)
        : rawContent;
    document.getElementById('editOrderNote').value = data.note || '';
    document.getElementById('editOrderDepartment').value = data.department || 'Công nghệ Thông tin';

    // Load Total Cost Display
    const totalCost = data.totalCost || 0;
    const totalCostValueEl = document.getElementById('editOrderTotalCostValue');
    if (totalCostValueEl) {
        totalCostValueEl.textContent = window.formatCurrency(totalCost);
    }
    
    // Setup click handler to open the existing Cost Modal (Admin Only)
    const costDisplayEl = document.getElementById('editOrderTotalCostDisplay');
    const canEditCosts = checkPermission('costs');
    if (costDisplayEl) {
        const adjustBtn = costDisplayEl.querySelector('.flex.items-center.gap-2');
        if (canEditCosts) {
            const dataStrEncoded = encodeURIComponent(JSON.stringify({ id: data.id, code: data.code }));
            costDisplayEl.onclick = () => window.openCostModal(dataStrEncoded);
            costDisplayEl.classList.add('cursor-pointer', 'hover:bg-emerald-100');
            costDisplayEl.classList.remove('cursor-default');
            if (adjustBtn) adjustBtn.classList.remove('hidden');
        } else {
            costDisplayEl.onclick = null;
            costDisplayEl.classList.remove('cursor-pointer', 'hover:bg-emerald-100');
            costDisplayEl.classList.add('cursor-default');
            if (adjustBtn) adjustBtn.classList.add('hidden');
        }
    }
    
    // RBAC: Disable fields if not permitted
    const fieldsToProtect = [
        { id: 'editOrderStatus', field: 'status' },
        { id: 'editOrderDeployDate', field: 'deployDate' },
        { id: 'editOrderCategory', field: 'category' },
        { id: 'editOrderDepartment', field: 'department' },
        { id: 'editOrderStylist', field: 'stylist' },
        { id: 'editOrderVideo', field: 'assignedVideo' },
        { id: 'editOrderPhoto', field: 'assignedPhoto' },
        { id: 'editOrderDesign', field: 'assignedDesign' },
        { id: 'editOrderNote', field: 'note' },
        { id: 'editOrderTitle', field: 'title' },
        { id: 'editOrderRequester', field: 'requester' },
        { id: 'editOrderDeadline', field: 'deadline' }
    ];

    fieldsToProtect.forEach(item => {
        const el = document.getElementById(item.id);
        if (el) {
            if (!checkPermission(item.field)) {
                el.disabled = true;
                el.classList.add('bg-slate-50', 'opacity-70', 'cursor-not-allowed');
            } else {
                el.disabled = false;
                el.classList.remove('bg-slate-50', 'opacity-70', 'cursor-not-allowed');
            }
        }
    });

    const modal = document.getElementById('editOrderModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    // Khung soạn thảo mục tiêu của các nút Chèn ảnh/link/bảng khi mở popup Sửa đơn
    window.lastFocusedEditorId = 'editOrderContent';
    if (window._editorSavedRanges) delete window._editorSavedRanges.editOrderContent;

    // Load real-time Collaboration, Proofing, Model Booking & Schedule Sync panels
    if (typeof window.openOrderCollaborationPanel === 'function') {
        window.openOrderCollaborationPanel(data);
    }
};

window.toggleExtraFields = function() {
    const content = document.getElementById('extraFieldsContent');
    const icon = document.getElementById('extraFieldsIcon');
    if (content.classList.contains('hidden')) {
        content.classList.remove('hidden');
        icon.style.transform = 'rotate(180deg)';
    } else {
        content.classList.add('hidden');
        icon.style.transform = 'rotate(0deg)';
    }
};

window.closeEditModal = function() {
    const modal = document.getElementById('editOrderModal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
};

window.openCostModal = function(dataStr) {
    if (!checkPermission('costs') && !checkPermission('finance_view')) {
        showToast('Từ chối!', 'Bạn không có quyền xem hoặc chỉnh sửa chi phí.', 'block', 'error');
        return;
    }
    const data = JSON.parse(decodeURIComponent(dataStr));
    const currentData = window.allOrdersData.find(o => o.id === data.id) || data;
    const canEdit = checkPermission('costs');
    
    document.getElementById('costOrderId').value = currentData.id;
    document.getElementById('costOrderCode').textContent = `ORDER: ${currentData.code || currentData.id.substring(0,8)}`;
    
    const costs = currentData.costs || {};
    const fields = ['model', 'makeup', 'studio', 'travel', 'video', 'photo', 'stylist', 'assistant', 'other'];
    
    fields.forEach(f => {
        const input = document.getElementById(`cost-${f}`);
        if (input) {
            input.value = costs[f] || 0;
            input.disabled = !canEdit;
        }
    });
    
    const noteInput = document.getElementById('cost-note');
    if (noteInput) {
        noteInput.value = costs.note || '';
        noteInput.disabled = !canEdit;
    }
    const saveBtn = document.getElementById('saveCostBtn');
    if (saveBtn) saveBtn.classList.toggle('hidden', !canEdit);
    
    window.calculateTotalCost();
    
    const modal = document.getElementById('costModal');
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    modal.classList.add('open');
};

window.calculateTotalCost = function() {
    const fields = ['model', 'makeup', 'studio', 'travel', 'video', 'photo', 'stylist', 'assistant', 'other'];
    let total = 0;
    fields.forEach(f => {
        const val = document.getElementById(`cost-${f}`).value;
        total += Number(val || 0);
    });
    const display = document.getElementById('costTotalDisplay');
    if (display) display.textContent = total.toLocaleString('vi-VN');
    return total;
};

window.closeCostModal = function() {
    const modal = document.getElementById('costModal');
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    modal.classList.remove('open');
};

window.saveCostDetails = async function() {
    if (!checkPermission('costs')) {
        showToast('Từ chối!', 'Bạn không có quyền lưu chi phí.', 'block', 'error');
        return;
    }
    const id = document.getElementById('costOrderId').value;
    const fields = ['model', 'makeup', 'studio', 'travel', 'video', 'photo', 'stylist', 'assistant', 'other'];
    const costs = {};
    let total = 0;
    
    fields.forEach(f => {
        const val = Number(document.getElementById(`cost-${f}`).value || 0);
        costs[f] = val;
        total += val;
    });
    costs.note = document.getElementById('cost-note').value;
    
    const btn = document.getElementById('saveCostBtn');
    const originalHtml = btn.innerHTML;
    btn.innerHTML = '<span class="material-symbols-outlined text-[20px] animate-spin">progress_activity</span> Đang lưu...';
    btn.disabled = true;
    
    try {
        await window.updateOrderWithHistory(id, {
            costs: costs,
            totalCost: total
        });
        showToast('Thành công!', 'Đã cập nhật chi phí đơn hàng.', 'payments', 'success');
        window.closeCostModal();
    } catch (error) {
        console.error("Lỗi lưu chi phí:", error);
        showToast('Lỗi!', 'Không thể lưu thông tin chi phí.', 'error', 'error');
    } finally {
        btn.innerHTML = originalHtml;
        btn.disabled = false;
    }
};

window.saveEditOrder = async function() {
    if (!checkPermission('orders_edit_any')) {
        showToast('Từ chối!', 'Bạn không có quyền lưu chỉnh sửa.', 'block', 'error');
        return;
    }
    const id = document.getElementById('editOrderId').value;
    const code = document.getElementById('editOrderCode').value;
    const status = document.getElementById('editOrderStatus').value;
    const title = document.getElementById('editOrderTitle').value;
    const requester = document.getElementById('editOrderRequester').value;
    const deadline = document.getElementById('editOrderDeadline').value;
    const deployDate = document.getElementById('editOrderDeployDate').value;
    const category = document.getElementById('editOrderCategory').value;
    const stylist = document.getElementById('editOrderStylist').value;
    const assignedVideo = document.getElementById('editOrderVideo').value;
    const assignedPhoto = document.getElementById('editOrderPhoto').value;
    const assignedDesign = document.getElementById('editOrderDesign').value;
    const department = document.getElementById('editOrderDepartment').value;
    const note = document.getElementById('editOrderNote').value;
    _syncFullscreenEditorBack('editOrderContent');
    const editContentEl = document.getElementById('editOrderContent');
    const content = editContentEl.innerHTML;

    if (!title || !requester || !deadline) {
        showToast('Lỗi!', 'Vui lòng điền đủ các trường bắt buộc.', 'error', 'error');
        return;
    }
    if (editContentEl.querySelector('[data-img-uploading="1"]')) {
        showToast('Ảnh đang tải lên', 'Vui lòng đợi ảnh tải xong rồi hãy lưu thay đổi.', 'hourglass_top', 'warning');
        return;
    }
    const contentSizeKB = _contentSizeKB(content);
    if (contentSizeKB > 900) {
        showToast('Nội dung quá lớn!', `Nội dung đang là ${contentSizeKB} KB, vượt giới hạn lưu trữ 1MB. Hãy xóa bớt ảnh/bảng hoặc dùng nút "Chèn ảnh" để tải ảnh lên máy chủ ảnh.`, 'error', 'error');
        return;
    }

    const btn = document.getElementById('btnSaveEditOrder');
    const originalText = btn.innerHTML;
    btn.innerHTML = '<span class="material-symbols-outlined text-[18px] animate-spin">progress_activity</span>...';
    btn.disabled = true;

    try {
        const updatePayload = {
            status: status,
            title: title,
            requester: requester,
            deadline: deadline,
            deployDate: deployDate,
            category: category,
            stylist: stylist,
            assignedVideo: assignedVideo,
            assignedPhoto: assignedPhoto,
            assignedDesign: assignedDesign,
            department: department,
            note: note,
            content: content
        };
        if (typeof window.getSelectedBookedModels === 'function' && document.getElementById('editOrderModelsPanel')) {
            updatePayload.bookedModels = window.getSelectedBookedModels();
        }
        await window.updateOrderWithHistory(id, updatePayload);

        // Đóng chế độ Toàn màn hình (nếu đang mở) rồi đóng popup
        const fsOverlay = document.getElementById('editorFullscreenOverlay');
        if (fsOverlay) {
            fsOverlay.remove();
            document.body.style.overflow = '';
            window._fsOriginalEditor = null;
            window._fsContainerId = null;
        }
        window.closeEditModal();
        showToast('Thành công!', 'Đã cập nhật dữ liệu đơn ' + code + '.', 'check_circle', 'success');
        
        // LOG ACTIVITY
        if (window.logActivity) {
            window.logActivity('update', `Cập nhật đơn hàng ${code}`, `Thông tin đơn hàng ${code} đã được cập nhật qua bảng chỉnh sửa.`);
        }
    } catch (error) {
        console.error("Lỗi cập nhật:", error);
        const msg = String(error?.message || error?.code || '');
        const isSizeErr = /maximum size|longer than|1048487|1048576|resource-exhausted|too large/i.test(msg) || error?.code === 'resource-exhausted';
        showToast(
            'Lỗi!',
            isSizeErr
                ? `Không thể lưu vì nội dung vượt giới hạn dung lượng 1MB (hiện ${contentSizeKB} KB). Hãy xóa bớt ảnh/bảng rồi lưu lại.`
                : ('Không thể cập nhật đơn hàng. ' + (msg ? `(${msg})` : '')),
            'error',
            'error'
        );
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
};

// ===== Inline Edit =====
window.startInlineEdit = async function(element, dataStr, field) {
    if (element.classList.contains('editing')) return;

    // RBAC Check
    if (!checkPermission(field)) {
        showToast('Từ chối!', 'Bạn không có quyền chỉnh sửa nhanh trường này.', 'block', 'error');
        return;
    }
    
    // Prevent editing if multiple elements clicked too fast
    if (document.querySelector('.editing')) {
        const currentEdit = document.querySelector('.editing');
        if (currentEdit !== element) window.saveInlineEdit(currentEdit, currentEdit.dataset.id, currentEdit.dataset.field, currentEdit.querySelector('.inline-input')?.value, currentEdit.dataset.original);
    }
    
    element.classList.add('editing', 'relative');
    const data = JSON.parse(decodeURIComponent(dataStr));
    const rawFieldVal = data[field];
    const originalVal = ['orderDate', 'deployDate', 'deadline'].includes(field)
        ? toLocalYMD(rawFieldVal)
        : (typeof rawFieldVal === 'object' ? '' : String(rawFieldVal ?? ''));
    const id = data.id;
    
    element.dataset.id = id;
    element.dataset.field = field;
    element.dataset.original = originalVal;
    
    const safeVal = escapeHtml(originalVal);
    const safeJsVal = escapeJsStr(originalVal);
    const safeIdJs = escapeJsStr(id);
    
    let inputHtml = '';
    const commonSelectClass = "bg-white border-2 border-primary rounded-lg px-2 py-1 text-xs focus:outline-none focus:ring-4 focus:ring-primary/20 inline-input shadow-xl text-slate-700 absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[90%] min-w-[120px] max-w-full cursor-pointer transition-all";
    const commonInputClass = "bg-white border-2 border-primary rounded-lg px-2 py-1 text-sm focus:outline-none focus:ring-4 focus:ring-primary/20 inline-input shadow-xl text-slate-700 absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[90%] min-w-[120px] max-w-full transition-all";

    if (field === 'status') {
        let optionsHtml = '';
        (window.orderStatusesData || []).forEach(s => {
            optionsHtml += `<option value="${escapeHtml(s.name)}" ${originalVal === s.name ? 'selected' : ''}>${escapeHtml(s.name)}</option>`;
        });
        inputHtml = `<select class="${commonSelectClass} font-bold text-primary" onchange="this.blur()" onblur="saveInlineEdit(this.closest('.editing'), '${safeIdJs}', '${field}', this.value, '${safeJsVal}')">
            ${optionsHtml}
        </select>`;
    } else if (field === 'department') {
        let optionsHtml = '';
        (window.departmentsData || []).forEach(d => {
            optionsHtml += `<option value="${escapeHtml(d.name)}" ${originalVal === d.name ? 'selected' : ''}>${escapeHtml(d.name)}</option>`;
        });
        inputHtml = `<select class="${commonSelectClass}" onchange="this.blur()" onblur="saveInlineEdit(this.closest('.editing'), '${safeIdJs}', '${field}', this.value, '${safeJsVal}')">
            ${optionsHtml}
        </select>`;
    } else if (field === 'category') {
        let optionsHtml = '';
        let allowedCats = window.orderCategoriesData ? [...window.orderCategoriesData] : [];
        if (typeof window.checkOrderWindowOpen === 'function') {
            const result = await window.checkOrderWindowOpen();
            if (result && !result.allowed) {
                allowedCats = [];
            } else if (result && result.openCategories && !result.openCategories.includes('all')) {
                allowedCats = allowedCats.filter(c => result.openCategories.includes(c.name) || c.name === originalVal);
            }
        }
        if (originalVal && !allowedCats.some(c => c.name === originalVal)) {
            allowedCats.push({ name: originalVal });
        }
        allowedCats.forEach(c => {
            const catName = c.name || c;
            optionsHtml += `<option value="${escapeHtml(catName)}" ${originalVal === catName ? 'selected' : ''}>${escapeHtml(catName)}</option>`;
        });
        inputHtml = `<select class="${commonSelectClass}" onchange="this.blur()" onblur="saveInlineEdit(this.closest('.editing'), '${safeIdJs}', '${field}', this.value, '${safeJsVal}')">
            ${optionsHtml}
        </select>`;
    } else if (field === 'requester' || field === 'stylist' || field === 'assignedVideo' || field === 'assignedPhoto' || field === 'assignedDesign') {
        let optionsHtml = '<option value="-">-</option>';
        const sortedUsers = [...(window.allUsersData || [])]
            .filter(u => u && u.name)
            .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
        
        const displayUsers = (field === 'requester') 
            ? sortedUsers 
            : getCreativeAssignableStaff(sortedUsers);

        const deployRef = toLocalYMD(data.deployDate || data.deadline);
        displayUsers.forEach(u => {
            let label = u.name;
            if (field !== 'requester' && typeof window.getMemberWeeklyWorkload === 'function') {
                const wl = window.getMemberWeeklyWorkload(u.name, deployRef);
                label = `${u.name} (${wl.hours}h/tuần)`;
            }
            optionsHtml += `<option value="${escapeHtml(u.name)}" ${originalVal === u.name ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        });
        inputHtml = `<select class="${commonSelectClass} font-bold" onchange="this.blur()" onblur="saveInlineEdit(this.closest('.editing'), '${safeIdJs}', '${field}', this.value, '${safeJsVal}')">
            ${optionsHtml}
        </select>`;
    } else if (field === 'deadline' || field === 'deployDate' || field === 'orderDate') {
        inputHtml = `<input type="date" class="${commonInputClass}" value="${safeVal}" onblur="saveInlineEdit(this.closest('.editing'), '${safeIdJs}', '${field}', this.value, '${safeJsVal}')" />`;
    } else {
        inputHtml = `<input type="text" class="${commonInputClass} font-semibold" value="${safeVal}" onblur="saveInlineEdit(this.closest('.editing'), '${safeIdJs}', '${field}', this.value, '${safeJsVal}')" onkeydown="if(event.key==='Enter') this.blur();" />`;
    }
    
    const displayEl = element.querySelector('.display-val');
    if(displayEl) displayEl.style.opacity = '0';
    
    element.insertAdjacentHTML('beforeend', inputHtml);
    const inputEl = element.querySelector('.inline-input');
    if(inputEl) {
        inputEl.focus();
        if(inputEl.type === 'text') {
            const len = inputEl.value.length;
            inputEl.setSelectionRange(len, len);
        } else if (inputEl.tagName === 'SELECT' && typeof inputEl.showPicker === 'function') {
            try { inputEl.showPicker(); } catch (e) {}
        }
    }
};

window.saveInlineEdit = async function(element, id, field, newVal, oldVal) {
    if (!element) return;
    
    element.classList.remove('editing', 'relative');
    const inputEl = element.querySelector('.inline-input');
    if(inputEl) inputEl.remove();
    const displayEl = element.querySelector('.display-val');
    
    if (newVal === oldVal || newVal === null || newVal === undefined) {
         if(displayEl) displayEl.style.opacity = '1';
         return;
    }
    
    if (!checkPermission(field)) {
        showToast('Từ chối!', 'Bạn không có quyền chỉnh sửa trường này.', 'block', 'error');
        if(displayEl) displayEl.style.opacity = '1';
        return;
    }

    if(displayEl) {
        displayEl.style.opacity = '0.5';
    }
    
    try {
        await window.updateOrderWithHistory(id, {
            [field]: newVal
        });
        showToast('Lưu tự động', 'Đã cập nhật', 'check_circle', 'success');
        
        // LOG ACTIVITY (All fields)
        if (window.logActivity) {
            const fieldLabels = { 
                'status': 'trạng thái', 
                'title': 'tiêu đề', 
                'requester': 'người yêu cầu',
                'department': 'phòng ban',
                'category': 'phân loại',
                'stylist': 'stylist',
                'assignedVideo': 'video',
                'assignedPhoto': 'photo',
                'assignedDesign': 'design',
                'deadline': 'hạn chót',
                'deployDate': 'ngày triển khai',
                'orderDate': 'ngày đơn hàng',
                'note': 'ghi chú',
                'content': 'nội dung'
            };
            const label = fieldLabels[field] || field;
            window.logActivity('update', `Cập nhật ${label}`, `Trường ${label} đã được thay đổi từ "${oldVal}" sang "${newVal}"`);
        }
    } catch (error) {
        showToast('Lỗi!', 'Không thể lưu thay đổi.', 'error', 'error');
        if(displayEl) displayEl.style.opacity = '1';
    }
};

window.showUserTooltip = function(e, name) {
    clearTimeout(window.tooltipTimeout);
    const tooltip = document.getElementById('premium-tooltip');
    if (!tooltip) return;
    
    const header = tooltip.querySelector('.tooltip-title');
    if (header) header.textContent = 'Thông tin nhân sự';
    const body = tooltip.querySelector('.tooltip-body');
    const u = (window.allUsersData || []).find(x => x.name === name);
    const wl = typeof window.getMemberWeeklyWorkload === 'function' ? window.getMemberWeeklyWorkload(name) : null;
    
    if (u) {
        body.innerHTML = `
            <div class="flex flex-col gap-3 font-sans">
                <div class="flex items-center gap-3">
                    <div class="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-black text-xs shadow-inner">
                        ${escapeHtml((u.name || 'NV').substring(0,2).toUpperCase())}
                    </div>
                    <div>
                        <p class="text-sm font-black text-slate-800 leading-tight">${escapeHtml(u.name || '')}</p>
                        <p class="text-[10px] font-bold text-primary/70 uppercase tracking-tighter">${escapeHtml(u.dept || 'Phòng ban')}</p>
                    </div>
                </div>
                <div class="border-t border-slate-100 pt-3 flex flex-col gap-2">
                    <div class="flex items-center gap-3">
                        <div class="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary">
                            <span class="material-symbols-outlined text-[24px]">badge</span>
                        </div>
                        <div>
                            <p class="text-[10px] uppercase font-extrabold text-slate-400 tracking-widest">Mã nhân viên</p>
                            <p class="text-sm font-bold text-slate-700">${escapeHtml(u.empId || 'N/A')}</p>
                        </div>
                    </div>
                    <div class="flex items-center gap-3">
                        <div class="w-10 h-10 rounded-full bg-emerald-50 flex items-center justify-center text-emerald-600">
                            <span class="material-symbols-outlined text-[24px]">call</span>
                        </div>
                        <div>
                            <p class="text-[10px] uppercase font-extrabold text-slate-400 tracking-widest">Số điện thoại</p>
                            <p class="text-sm font-bold text-slate-700">${escapeHtml(u.phone || 'N/A')}</p>
                        </div>
                    </div>
                    ${wl ? `<div class="flex items-center justify-between pt-2 border-t border-slate-100 text-[11px] font-bold"><span class="text-slate-400">Tải lịch tuần này</span><span>${escapeHtml(wl.label)}</span></div>` : ''}
                    <div class="mt-1 pt-2 border-t border-slate-100 flex items-center justify-between">
                        <span class="text-[10px] font-extrabold text-slate-400 uppercase tracking-widest">Chức vụ</span>
                        <span class="px-2 py-0.5 rounded bg-slate-100 text-[10px] font-bold text-slate-600 uppercase">${escapeHtml(u.role || 'user')}</span>
                    </div>
                </div>
            </div>
        `;
    } else {
        body.innerHTML = `<p class="text-slate-400 italic py-2">Không tìm thấy thông tin thành viên này trong hệ thống.</p>`;
    }
    
    tooltip.classList.add('show');
    const targetElement = e.target ? e.target.closest('td') : null;
    if (targetElement) {
        window.updateTooltipPos(targetElement);
    }
};

window.hidePremiumTooltip = function() {
    window.tooltipTimeout = setTimeout(() => {
        const tooltip = document.getElementById('premium-tooltip');
        if (tooltip) tooltip.classList.remove('show');
    }, 100);
};

window.updateTooltipPos = function(element) {
    const tooltip = document.getElementById('premium-tooltip');
    if (!tooltip || !tooltip.classList.contains('show') || !element) return;
    
    const targetRect = element.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();
    
    // Default: Position to the right of the cell, shifted slightly right
    let finalX = targetRect.right + 15; 
    let finalY = targetRect.top;
    
    // If it goes off the right edge, flip to the left side
    if (finalX + tooltipRect.width > window.innerWidth - 20) {
        finalX = targetRect.left - tooltipRect.width - 15;
    }
    
    // If it goes off the bottom edge, push it up
    if (finalY + tooltipRect.height > window.innerHeight - 20) {
        finalY = window.innerHeight - tooltipRect.height - 20;
    }

    // Clamp to top
    if (finalY < 80) finalY = 80;
    
    tooltip.style.left = finalX + 'px';
    tooltip.style.top = finalY + 'px';
};

window.exportToExcel = function() {
    if (!window.currentFilteredOrders || window.currentFilteredOrders.length === 0) {
        alert("Không có dữ liệu để xuất.");
        return;
    }
    
    // Map data to Vietnamese columns
    const exportData = window.currentFilteredOrders.map(order => {
        return {
            "Mã đơn hàng": order.code || "-",
            "Người yêu cầu": order.requester || "-",
            "Phòng ban": order.department || "-",
            "Thể loại": order.category || "-",
            "Nội dung": order.title || "-",
            "Chi tiết nội dung": (order.content || "").replace(/<[^>]*>/g, ' '),
            "Ghi chú": order.note || "-",
            "Ngày order": formatDateDisplay(order.orderDate || order.createdAt),
            "Ngày triển khai": formatDateDisplay(order.deployDate),
            "Deadline": formatDateDisplay(order.deadline),
            "Trạng thái": order.status || "Chờ duyệt",
            "Stylist": order.stylist || "-",
            "Video": order.assignedVideo || "-",
            "Photo": order.assignedPhoto || "-",
            "Design": order.assignedDesign || "-",
            "Chi phí": order.totalCost || 0,
            "Ghi chú chi phí": (order.costs?.note || "-")
        };
    });

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    
    // Set column widths for all 17 columns
    const colWidths = [
        { wch: 15 }, // Mã
        { wch: 20 }, // Người yêu cầu
        { wch: 20 }, // Phòng ban
        { wch: 15 }, // Thể loại
        { wch: 40 }, // Nội dung
        { wch: 50 }, // Chi tiết nội dung
        { wch: 30 }, // Ghi chú
        { wch: 15 }, // Ngày order
        { wch: 15 }, // Ngày triển khai
        { wch: 15 }, // Deadline
        { wch: 15 }, // Trạng thái
        { wch: 20 }, // Stylist
        { wch: 20 }, // Video
        { wch: 20 }, // Photo
        { wch: 20 }, // Design
        { wch: 15 }, // Chi phí
        { wch: 30 }  // Ghi chú chi phí
    ];
    worksheet['!cols'] = colWidths;

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Đơn hàng");
    XLSX.writeFile(workbook, `NevoTask_Orders_${toLocalYMD(new Date())}.xlsx`);
};

function populateDropdown(selectId, data, defaultText = null, defaultValue = "") {
    const select = document.getElementById(selectId);
    if (!select || select.tagName !== 'SELECT') return;
    const currentVal = select.value;
    let html = defaultText ? `<option value="${escapeHtml(defaultValue)}">${escapeHtml(defaultText)}</option>` : '';
    html += (data || [])
        .filter(item => item && item.name)
        .map(item => `<option value="${escapeHtml(item.name)}">${escapeHtml(item.name)}</option>`)
        .join('');
    select.innerHTML = html;
    if (currentVal && data.some(d => d && d.name === currentVal)) {
        select.value = currentVal;
    }
}
window.populateDropdown = populateDropdown;

function populateMultiSelect(containerId, data, key) {
    const container = document.getElementById(containerId);
    if (!container) return;
    
    let html = `
        <div class="multi-select-item ${(!columnFilters[key] || columnFilters[key].length === 0) ? 'all-active' : ''}" id="all-${escapeHtml(key)}" onclick="toggleColumnFilter('${escapeJsStr(key)}', 'ALL', true)">
            <span>Tất cả</span>
        </div>`;
        
    (data || []).filter(item => item && item.name).forEach(item => {
        const isChecked = columnFilters[key] && columnFilters[key].includes(item.name);
        const jsName = escapeJsStr(item.name);
        html += `
            <div class="multi-select-item" onclick="var cb=this.querySelector('input'); cb.checked=!cb.checked; toggleColumnFilter('${escapeJsStr(key)}', '${jsName}', cb.checked)">
                <input type="checkbox" ${isChecked ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleColumnFilter('${escapeJsStr(key)}', '${jsName}', this.checked)">
                <span>${escapeHtml(item.name)}</span>
            </div>`;
    });
    container.innerHTML = html;
}
window.populateMultiSelect = populateMultiSelect;

window.getStatusColor = function(status) {
    if (status === 'Hoàn thành') return 'bg-emerald-100 text-emerald-700';
    if (status === 'Hủy') return 'bg-rose-100 text-rose-700';
    if (status === 'Đang xử lý') return 'bg-blue-100 text-blue-700';
    return 'bg-amber-100 text-amber-700';
};

    window.initOrdersTracker = function() {
        if (!window.db || window._ordersTrackerInitialized) return;
        window._ordersTrackerInitialized = true;
        
        // --- 0. USERS SYNC ---
        const usersRef = window.fsCollection(window.db, "users");
        window.fsOnSnapshot(usersRef, (snapshot) => {
            window.allUsersData = [];
            snapshot.forEach(docSnap => window.allUsersData.push({ id: docSnap.id, ...docSnap.data() }));
            
            // Sync current user's profile changes to localStorage automatically
            const currentEmpId = localStorage.getItem('nevo_empId');
            if (currentEmpId) {
                const me = window.allUsersData.find(u => u.id === currentEmpId || (u.empId && u.empId.toLowerCase() === currentEmpId.toLowerCase()));
                if (me) {
                    if (me.dept && me.dept !== localStorage.getItem('nevo_dept')) {
                        localStorage.setItem('nevo_dept', me.dept);
                    }
                    if (me.role && me.role !== localStorage.getItem('nevo_role')) {
                        localStorage.setItem('nevo_role', me.role);
                    }
                    if (me.name && me.name !== localStorage.getItem('nevo_user')) {
                        localStorage.setItem('nevo_user', me.name);
                    }
                    if (typeof window.refreshPermissionUI === 'function') {
                        window.refreshPermissionUI();
                    }
                }
            }
            
            const staff = [...window.allUsersData]
                .filter(u => u && u.name)
                .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'vi'));
            const creativeStaff = getCreativeAssignableStaff(staff);

            // Populate Create Order #requester with real users!
            populateDropdown('requester', staff);

            // Multi-select staff
            populateMultiSelect('menu-requester', staff, 'requester');
            populateMultiSelect('menu-stylist', creativeStaff, 'stylist');
            populateMultiSelect('menu-assignedVideo', creativeStaff, 'assignedVideo');
            populateMultiSelect('menu-assignedPhoto', creativeStaff, 'assignedPhoto');
            populateMultiSelect('menu-assignedDesign', creativeStaff, 'assignedDesign');
            
            // Populate Edit Modal Personnel Dropdowns
            populateDropdown('editOrderStylist', creativeStaff, '- Chưa chọn -');
            populateDropdown('editOrderVideo', creativeStaff, '- Chưa chọn -');
            populateDropdown('editOrderPhoto', creativeStaff, '- Chưa chọn -');
            populateDropdown('editOrderDesign', creativeStaff, '- Chưa chọn -');
            
            // Populate Create Page Personnel Dropdowns
            populateDropdown('assignedStylist', creativeStaff, '- Chưa chọn -');
            populateDropdown('assignedVideo', creativeStaff, '- Chưa chọn -');
            populateDropdown('assignedPhoto', creativeStaff, '- Chưa chọn -');
            populateDropdown('assignedDesign', creativeStaff, '- Chưa chọn -');

            // Populate Schedule User Filter
            if (typeof window.refreshScheduleFilters === 'function') {
                window.refreshScheduleFilters();
            } else {
                populateDropdown('scheduleUserFilter', staff, 'Tất cả thành viên', 'all');
            }

            if (window.currentPage === 'reports' && typeof window.renderReports === 'function') {
                window.renderReports();
            }

            if (window.allOrdersData && window.allOrdersData.length > 0) window.renderOrdersTable();
        });

        // --- 1. DEPARTMENTS SYNC ---
        const deptsRef = window.fsCollection(window.db, "departments");
        const qDepts = window.fsQuery(deptsRef, window.fsOrderBy("name"));
        window.fsOnSnapshot(qDepts, (snapshot) => {
            window.departmentsData = [];
            snapshot.forEach(doc => window.departmentsData.push({ id: doc.id, ...doc.data() }));
            populateDropdown('department', window.departmentsData);
            populateDropdown('editOrderDepartment', window.departmentsData);
            populateDropdown('budgetFilterDept', window.departmentsData, 'Tất cả phòng ban', 'all');
            populateMultiSelect('menu-department', window.departmentsData, 'department');
            if (typeof window.updatePlanningDepartmentFilter === 'function') {
                window.updatePlanningDepartmentFilter();
                if (typeof window.initMockupPlanningRows === 'function') {
                    window.initMockupPlanningRows();
                }
            }
            if (typeof window.updateFinanceDeptDropdown === 'function') {
                window.updateFinanceDeptDropdown();
            }
            if (typeof window.refreshScheduleFilters === 'function') {
                window.refreshScheduleFilters();
            }
        });

        // --- 2. ORDER STATUSES SYNC ---
        const statusRef = window.fsCollection(window.db, "order_statuses");
        const qStatus = window.fsQuery(statusRef, window.fsOrderBy("order"));
        window.fsOnSnapshot(qStatus, (snapshot) => {
            window.orderStatusesData = [];
            snapshot.forEach(doc => window.orderStatusesData.push({ id: doc.id, ...doc.data() }));
            populateDropdown('editOrderStatus', window.orderStatusesData);
            populateDropdown('filterStatus', window.orderStatusesData, 'Tất cả trạng thái');
            populateMultiSelect('menu-status', window.orderStatusesData, 'status');
            if (window.allOrdersData.length > 0) window.renderOrdersTable();
        });

        // --- 2.5 ORDER CATEGORIES SYNC ---
        const categoryRef = window.fsCollection(window.db, "order_categories");
        const qCategory = window.fsQuery(categoryRef, window.fsOrderBy("name"));
        window.fsOnSnapshot(qCategory, (snapshot) => {
            window.orderCategoriesData = [];
            const seenNames = new Set();
            snapshot.forEach(doc => {
                const data = doc.data();
                if (data.name && !seenNames.has(data.name.toLowerCase())) {
                    window.orderCategoriesData.push({ id: doc.id, ...data });
                    seenNames.add(data.name.toLowerCase());
                }
            });
            if (window.updateOrderCategoryDropdown) {
                window.updateOrderCategoryDropdown();
            } else {
                populateDropdown('orderCategory', window.orderCategoriesData, '- Chọn thể loại -');
            }
            populateDropdown('editOrderCategory', window.orderCategoriesData, '- Chọn thể loại -');
            populateDropdown('budgetFilterCategory', window.orderCategoriesData, 'Tất cả hạng mục', 'all');
            populateMultiSelect('menu-category', window.orderCategoriesData, 'category');
            if (window.allOrdersData.length > 0) window.renderOrdersTable();
            if (window.currentPage === 'planning') {
                if (typeof window.renderPlanningTable === 'function') window.renderPlanningTable();
                if (typeof window.renderPlanningReport === 'function') window.renderPlanningReport();
            }
        });

        // --- 3. ORDERS SYNC ---
        const ordersRef = window.fsCollection(window.db, "orders");
        const qAll = window.fsQuery(ordersRef, window.fsOrderBy("createdAt", "desc"));
        let isInitialLoadAllOrders = true;
        
        // Request notification permission if not granted (Wrapped in try-catch to avoid breaking Safari/iOS)
        try {
            if ("Notification" in window && Notification.permission !== "granted" && Notification.permission !== "denied") {
                Notification.requestPermission().catch(e => console.warn("Notification permission error:", e));
            }
        } catch (err) {
            console.warn("Could not request notification permission:", err);
        }

        window.fsOnSnapshot(qAll, (snapshot) => {
            window.allOrdersData = [];
            const seenCodes = new Set();
            snapshot.forEach((doc) => {
                const data = doc.data();
                if (data.code && seenCodes.has(data.code)) {
                    console.warn(`[OrderSync Warning] Phát hiện trùng mã: ${data.code} (ID: ${doc.id})`);
                } else if (data.code) {
                    seenCodes.add(data.code);
                }
                window.allOrdersData.push({ id: doc.id, ...data });
            });
            
            // Check for newly added orders
            if (!isInitialLoadAllOrders) {
                snapshot.docChanges().forEach((change) => {
                    if (change.type === 'added') {
                        const order = change.doc.data();
                        const title = order.title || 'Không có tiêu đề';
                        window.showToast(`🔔 Đơn hàng mới: ${title}`, 'success');
                        
                        if ("Notification" in window && Notification.permission === 'granted') {
                            new Notification('Đơn hàng mới', {
                                body: `${title} (${order.code || ''})`,
                                icon: 'https://bizweb.dktcdn.net/100/598/325/themes/1047287/assets/footers2_one_logo.png'
                            });
                        }
                    }
                });
            }
            isInitialLoadAllOrders = false;
            
            // Render visible components
            if (window.currentPage === 'orders') {
                if (window.currentOrdersView === 'weekly' && window.renderWeeklyBoard) {
                    window.renderWeeklyBoard();
                } else if (window.currentOrdersView === 'kanban' && window.renderKanbanBoard) {
                    window.renderOrdersTable();
                    window.renderKanbanBoard();
                } else if (window.renderOrdersTable) {
                    window.renderOrdersTable();
                }
            }
            if (window.currentPage === 'dashboard') window.renderDashboardTable();
            if (window.currentPage === 'profile' && typeof window.updateProfilePage === 'function') window.updateProfilePage();
            
            if (window.currentPage === 'reports') {
                window.renderReports();
                if (typeof window.renderCategoryStats === 'function') window.renderCategoryStats();
            }
            if (window.currentPage === 'detailed-report') {
                if (typeof window.renderDetailedReport === 'function') window.renderDetailedReport();
            }
            if (window.currentPage === 'planning') {
                if (typeof window.renderPlanningReport === 'function') window.renderPlanningReport();
            }
            if (window.currentPage === 'budgetReport') {
                if (typeof window.renderBudgetReport === 'function') window.renderBudgetReport();
                if (typeof window.renderFinancePage === 'function') window.renderFinancePage();
            }
        });

        // --- 4. ACTIVITIES SYNC ---
        const activitiesRef = window.fsCollection(window.db, "activities");
        const activitiesQuery = window.fsQuery(activitiesRef, window.fsOrderBy("createdAt", "desc"), window.fsLimit(20));
        window.fsOnSnapshot(activitiesQuery, (snapshot) => {
            window.allActivitiesData = [];
            snapshot.forEach(doc => window.allActivitiesData.push({ id: doc.id, ...doc.data() }));
            if (window.renderRecentActivity) window.renderRecentActivity();
        });
    };

// Auto start tracking
if (window.initOrdersTracker) {
    window.initOrdersTracker();
}

// Register module functions and flush any clicks made during script loading
window._realFilterOrdersByWeek = window.filterOrdersByWeek;
window._realSwitchOrdersView = window.switchOrdersView;
if (window._pendingWeeklyFilter) {
    const p = window._pendingWeeklyFilter;
    delete window._pendingWeeklyFilter;
    if (typeof window.filterOrdersByWeek === 'function') {
        window.filterOrdersByWeek(p.offset, p.e);
    }
}
if (window._pendingOrdersView) {
    const m = window._pendingOrdersView;
    delete window._pendingOrdersView;
    if (typeof window.switchOrdersView === 'function') {
        window.switchOrdersView(m);
    }
}

