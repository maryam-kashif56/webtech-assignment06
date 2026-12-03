/* Splitwisem Expense Splitter */

import Chart from 'chart.js/auto';
import {
    login,
    signup,
    logout,
    getUser,
    onAuthChange,
    handleAuthCallback,
    refreshSession,
    AuthError,
    MissingIdentityError
} from '@netlify/identity';

const $ = (id) => document.getElementById(id);

const CATEGORIES = ['Food', 'Rent', 'Transport', 'Utilities', 'Shopping', 'Entertainment', 'Other'];
const PENDING_JOIN_KEY = 'splitwisem:pending-join';

let currentUser = null;
let groups = [];
let activeGroup = null;
let members = [];
let expenses = [];
let settlements = [];
let authMode = 'login';

let categoryChart = null;
let monthlyChart = null;

const money = (paisa) =>
    `PKR ${(Number(paisa || 0) / 100).toLocaleString('en-PK', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    })}`;

const toPaisa = (value) => Math.round(Number(value) * 100);

const today = () => new Date().toISOString().slice(0, 10);

const escapeHTML = (value = '') =>
    String(value).replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));

let toastTimer = null;

function toast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function showError(id, message) {
    $(id).textContent = message;
}

function memberName(id) {
    const m = members.find(x => x.user_id === id);
    return m?.display_name || m?.email || 'Member';
}

function centsSplit(total, count) {
    const base = Math.floor(total / count);
    const remainder = total % count;

    return Array.from(
        { length: count },
        (_, i) => base + (i < remainder ? 1 : 0)
    );
}


// API client — the browser's Identity session cookie authenticates each call
function readJwtCookie() {
    const match = document.cookie.match(/(?:^|;\s*)nf_jwt=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
}

async function api(path, { method = 'GET', body } = {}, retried = false) {
    const headers = { accept: 'application/json' };
    const token = readJwtCookie();

    if (token) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const res = await fetch(`/api${path}`, {
        method,
        headers,
        credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body)
    });

    if (res.status === 401 && !retried) {
        const refreshed = await refreshSession().catch(() => null);
        if (refreshed) return api(path, { method, body }, true);
    }

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
        throw new Error(data.error || 'Something went wrong. Please try again.');
    }

    return data;
}


// Calculate balances
function calculateBalances() {
    const balances = {};

    members.forEach(m => {
        balances[m.user_id] = 0;
    });

    expenses.forEach(e => {
        balances[e.paid_by] =
            (balances[e.paid_by] || 0) + Number(e.amount_paisa);

        (e.splits || []).forEach(s => {
            balances[s.user_id] =
                (balances[s.user_id] || 0) - Number(s.amount_paisa);
        });
    });

    settlements.forEach(s => {
        balances[s.paid_by] =
            (balances[s.paid_by] || 0) - Number(s.amount_paisa);

        balances[s.paid_to] =
            (balances[s.paid_to] || 0) + Number(s.amount_paisa);
    });

    return balances;
}


// Simplify payments between members
function simplifyDebts(balances) {
    const creditors = [];
    const debtors = [];

    Object.entries(balances).forEach(([id, value]) => {
        if (value > 0) {
            creditors.push({ id, amount: value });
        }

        if (value < 0) {
            debtors.push({ id, amount: -value });
        }
    });

    creditors.sort((a, b) => b.amount - a.amount);
    debtors.sort((a, b) => b.amount - a.amount);

    const result = [];

    let i = 0;
    let j = 0;

    while (i < debtors.length && j < creditors.length) {
        const amount = Math.min(
            debtors[i].amount,
            creditors[j].amount
        );

        if (amount > 0) {
            result.push({
                from: debtors[i].id,
                to: creditors[j].id,
                amount
            });
        }

        debtors[i].amount -= amount;
        creditors[j].amount -= amount;

        if (debtors[i].amount === 0) i++;
        if (creditors[j].amount === 0) j++;
    }

    return result;
}


// Authentication
function authErrorMessage(error) {
    if (error instanceof MissingIdentityError) {
        return 'Accounts are not available in this environment yet.';
    }

    if (error instanceof AuthError) {
        const msg = (error.message || '').toLowerCase();

        if (msg.includes('not confirmed')) {
            return 'Please confirm your email first. Check your inbox for the link.';
        }

        switch (error.status) {
            case 400:
            case 401:
                return authMode === 'login'
                    ? 'Invalid email or password.'
                    : error.message;
            case 403:
                return 'Sign ups are currently disabled.';
            case 422:
                return error.message || 'Check your email and password.';
            case 429:
                return 'Too many attempts. Please try again in a few minutes.';
            default:
                return error.message;
        }
    }

    return error?.message || 'Something went wrong. Please try again.';
}

let showingApp = false;

async function loadSession() {
    try {
        const result = await handleAuthCallback();

        if (result?.type === 'confirmation') {
            toast('Email confirmed. Welcome to Splitwisem!');
        }
    } catch (error) {
        showError('auth-message', authErrorMessage(error));
    }

    const user = await getUser();

    if (user) {
        currentUser = user;
        await showApp();
    } else {
        showAuth();
    }

    onAuthChange((event, user) => {
        if (event === 'logout' || !user) {
            currentUser = null;
            showingApp = false;
            activeGroup = null;
            groups = [];
            members = [];
            expenses = [];
            settlements = [];
            showAuth();
            return;
        }

        currentUser = user;

        if (event === 'login' && !showingApp) {
            showApp();
        }
    });
}

function showAuth() {
    $('auth-view').hidden = false;
    $('app-view').hidden = true;
    $('user-area').innerHTML = '';
}

async function showApp() {
    showingApp = true;

    $('auth-view').hidden = true;
    $('app-view').hidden = false;

    $('user-area').innerHTML = `
        <span>${escapeHTML(currentUser.email || 'Signed in')}</span>
        <button class="btn secondary small-btn" id="logout-btn">
            Log out
        </button>
    `;

    $('logout-btn').onclick = async () => {
        try {
            await logout();
        } finally {
            showingApp = false;
            showAuth();
        }
    };

    await loadGroups();
    await joinFromInvite();
}

$('auth-form').addEventListener('submit', async e => {
    e.preventDefault();

    showError('auth-message', '');

    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    const submit = $('auth-submit');

    submit.disabled = true;

    try {
        if (authMode === 'signup') {
            const user = await signup(email, password, {
                display_name: email.split('@')[0]
            });

            if (!user.confirmedAt) {
                showError(
                    'auth-message',
                    'Account created. Check your email to confirm, then log in.'
                );
                return;
            }

            currentUser = user;
            toast('Account created');
        } else {
            currentUser = await login(email, password);
            toast('Welcome back');
        }

        if (!showingApp) await showApp();
    } catch (error) {
        showError('auth-message', authErrorMessage(error));
    } finally {
        submit.disabled = false;
    }
});

document.querySelectorAll('[data-auth]').forEach(b => {
    b.onclick = () => {
        authMode = b.dataset.auth;

        document.querySelectorAll('[data-auth]').forEach(x => {
            x.classList.toggle('active', x === b);
        });

        $('auth-title').textContent =
            authMode === 'signup'
                ? 'Create your account'
                : 'Welcome back';

        $('auth-submit').textContent =
            authMode === 'signup' ? 'Sign up' : 'Log in';

        $('auth-password').autocomplete =
            authMode === 'signup' ? 'new-password' : 'current-password';

        showError('auth-message', '');
    };
});


// Groups
async function loadGroups() {
    try {
        groups = await api('/groups');
    } catch (error) {
        toast(error.message);
        $('groups-list').innerHTML = '<p class="muted">Could not load groups.</p>';
        return;
    }

    renderGroups();

    if (activeGroup) {
        const found = groups.find(g => g.id === activeGroup.id);

        if (found) {
            await selectGroup(found);
        } else {
            activeGroup = null;
        }
    }

    if (!activeGroup && groups.length) {
        await selectGroup(groups[0]);
    }

    updateOverview();
    renderCharts();
}

function renderGroups() {
    $('group-count').textContent = groups.length;

    $('groups-list').innerHTML = groups.length
        ? groups.map(g => `
            <div class="group-item ${activeGroup?.id === g.id ? 'active' : ''}"
                 data-id="${g.id}">
                <strong>${escapeHTML(g.name)}</strong>
                <small>${escapeHTML(g.description || 'Shared expenses')}</small>
            </div>
        `).join('')
        : '<p class="muted">No groups yet. Create your first group.</p>';

    document.querySelectorAll('.group-item').forEach(el => {
        el.onclick = () => {
            selectGroup(groups.find(g => g.id === el.dataset.id));
        };
    });
}

$('new-group-btn').onclick = () => {
    $('group-dialog').showModal();
};

$('export-csv-btn').onclick = () => {
    exportGroupCSV();
};

$('group-form').addEventListener('submit', async e => {
    e.preventDefault();

    const name = $('group-name').value.trim();

    if (!name) return;

    let group;

    try {
        group = await api('/groups', {
            method: 'POST',
            body: {
                name,
                description: $('group-description').value.trim()
            }
        });
    } catch (error) {
        toast(error.message);
        return;
    }

    $('group-dialog').close();
    $('group-form').reset();

    toast('Group created');

    activeGroup = group;
    await loadGroups();
});


// Select a group and load its information
async function selectGroup(group) {
    if (!group) return;

    activeGroup = group;
    renderGroups();

    let detail;

    try {
        detail = await api(`/groups/${encodeURIComponent(group.id)}`);
    } catch (error) {
        toast(error.message);
        return;
    }

    activeGroup = detail.group;
    members = detail.members || [];
    expenses = detail.expenses || [];
    settlements = detail.settlements || [];

    renderGroup();
    updateOverview();
    renderCharts();
}

// Display group information
function renderGroup() {
    if (!activeGroup) return;

    const balances = calculateBalances();
    const debts = simplifyDebts(balances);

    const invite =
        `${location.origin}${location.pathname}?join=${encodeURIComponent(activeGroup.invite_code || '')}`;

    $('group-detail').innerHTML = `
        <div class="detail-title">
            <div>
                <h2>${escapeHTML(activeGroup.name)}</h2>
                <p class="muted">
                    ${members.length} members ·
                    ${escapeHTML(activeGroup.description || 'Shared group')}
                </p>
            </div>

            <div class="detail-actions">
                <button class="btn secondary small-btn" id="copy-invite">
                    Invite link
                </button>

                <button class="btn primary small-btn" id="add-expense">
                    ＋ Expense
                </button>
            </div>
        </div>

        <div class="invite-box">
            <span>
                Invite members with this link:
                <b>${escapeHTML(invite)}</b>
            </span>
            <button class="text-btn" id="copy-invite-2">Copy</button>
        </div>

        <h3 class="subheading">Member balances</h3>

        <div class="balance-grid">
            ${members.map(m => `
                <div class="balance-item">
                    <span>${escapeHTML(memberName(m.user_id))}</span>
                    <strong class="${balances[m.user_id] >= 0 ? 'positive' : 'negative'}">
                        ${balances[m.user_id] >= 0 ? '+' : '−'}
                        ${money(Math.abs(balances[m.user_id] || 0))}
                    </strong>
                </div>
            `).join('')}
        </div>

        <div class="section-heading">
            <h3 class="subheading">Simplified payments</h3>
            <button class="btn secondary small-btn" id="settle-open">
                Record payment
            </button>
        </div>

        <div>
            ${debts.length
            ? debts.map(d => `
                    <div class="debt-row">
                        <span>
                            <b>${escapeHTML(memberName(d.from))}</b>
                            pays
                            <b>${escapeHTML(memberName(d.to))}</b>
                        </span>
                        <strong>${money(d.amount)}</strong>
                    </div>
                `).join('')
            : '<p class="muted">Everyone is settled up!</p>'
        }
        </div>

        <h3 class="subheading">Expense & settlement history</h3>

        <div class="form-row">
            <label>
                Category filter
                <select id="filter-category">
                    <option value="">All categories</option>
                    ${CATEGORIES.map(x => `<option>${x}</option>`).join('')}
                </select>
            </label>

            <label>
                Member filter
                <select id="filter-member">
                    <option value="">All members</option>
                    ${members.map(m => `
                        <option value="${escapeHTML(m.user_id)}">
                            ${escapeHTML(memberName(m.user_id))}
                        </option>
                    `).join('')}
                </select>
            </label>
        </div>

        <label>
            From date
            <input id="filter-date" type="date">
        </label>

        <div id="history-list"></div>
    `;

    $('copy-invite').onclick = $('copy-invite-2').onclick = () => {
        navigator.clipboard.writeText(invite)
            .then(() => toast('Invite link copied'))
            .catch(() => toast('Could not copy. Select the link and copy it manually.'));
    };

    $('add-expense').onclick = () => openExpense();

    $('settle-open').onclick = () => openSettle();

    ['filter-category', 'filter-member', 'filter-date'].forEach(id => {
        $(id).onchange = renderHistory;
    });

    renderHistory();
}


// Expense and settlement history
function renderHistory() {
    const category = $('filter-category')?.value || '';
    const member = $('filter-member')?.value || '';
    const date = $('filter-date')?.value || '';

    const items = [
        ...expenses
            .filter(x =>
                (!category || x.category === category) &&
                (!member ||
                    x.paid_by === member ||
                    (x.splits || []).some(s => s.user_id === member)
                ) &&
                (!date || x.expense_date >= date)
            )
            .map(x => ({ ...x, kind: 'expense' })),

        ...settlements
            .filter(x =>
                (!member || x.paid_by === member || x.paid_to === member) &&
                (!date || x.settlement_date >= date)
            )
            .map(x => ({ ...x, kind: 'settlement' }))
    ].sort((a, b) =>
        (b.expense_date || b.settlement_date)
            .localeCompare(a.expense_date || a.settlement_date)
    );

    $('history-list').innerHTML = items.length
        ? items.map(x => x.kind === 'expense'
            ? `
                <div class="history-row">
                    <div>
                        <span>
                            <b>${escapeHTML(x.description)}</b> ·
                            ${money(x.amount_paisa)}
                        </span>
                        <small>
                            ${escapeHTML(x.category)} ·
                            paid by ${escapeHTML(memberName(x.paid_by))} ·
                            ${x.expense_date}
                        </small>
                    </div>

                    <div class="history-actions">
                        <button class="text-btn" data-edit="${x.id}">
                            Edit
                        </button>
                        <button class="text-btn danger" data-delete="${x.id}">
                            Delete
                        </button>
                    </div>
                </div>
            `
            : `
                <div class="history-row">
                    <div>
                        <span>Settlement · ${money(x.amount_paisa)}</span>
                        <small>
                            ${escapeHTML(memberName(x.paid_by))} paid
                            ${escapeHTML(memberName(x.paid_to))} ·
                            ${x.settlement_date}
                        </small>
                    </div>
                </div>
            `
        ).join('')
        : '<p class="muted">No matching activity.</p>';

    document.querySelectorAll('[data-edit]').forEach(b => {
        b.onclick = () => {
            openExpense(expenses.find(x => x.id === b.dataset.edit));
        };
    });

    document.querySelectorAll('[data-delete]').forEach(b => {
        b.onclick = () => deleteExpense(b.dataset.delete);
    });
}


// Add or edit expense
function openExpense(existing = null) {
    $('expense-form').reset();
    showError('expense-message', '');

    $('expense-id').value = existing?.id || '';

    $('expense-dialog-title').textContent =
        existing ? 'Edit expense' : 'Add an expense';

    $('expense-description').value = existing?.description || '';

    $('expense-amount').value =
        existing ? existing.amount_paisa / 100 : '';

    $('expense-date').value = existing?.expense_date || today();

    $('expense-category').value = existing?.category || 'Food';

    const defaultPayer = existing?.paid_by || currentUser?.id;

    $('expense-payer').innerHTML = members.map(m => `
        <option value="${escapeHTML(m.user_id)}"
            ${defaultPayer === m.user_id ? 'selected' : ''}>
            ${escapeHTML(memberName(m.user_id))}
        </option>
    `).join('');

    const selected =
        existing?.splits?.map(s => s.user_id) ||
        members.map(m => m.user_id);

    $('split-members').innerHTML = members.map(m => `
        <label>
            <input type="checkbox"
                   value="${escapeHTML(m.user_id)}"
                   ${selected.includes(m.user_id) ? 'checked' : ''}>
            ${escapeHTML(memberName(m.user_id))}
        </label>
    `).join('');

    $('split-type').value = existing?.split_type || 'equal';

    $('custom-splits').hidden =
        $('split-type').value !== 'custom';

    buildCustomSplits(existing?.splits || []);

    $('split-type').onchange = () => {
        $('custom-splits').hidden =
            $('split-type').value !== 'custom';

        buildCustomSplits(currentCustomValues());
    };

    $('split-members').onchange = () => {
        buildCustomSplits(currentCustomValues());
    };

    $('expense-dialog').showModal();
}

function currentCustomValues() {
    return [...document.querySelectorAll('input[data-custom]')]
        .filter(i => i.value !== '')
        .map(i => ({ user_id: i.dataset.custom, amount_paisa: toPaisa(i.value) }));
}


// Custom split amounts
function buildCustomSplits(existing = []) {
    const checked = [
        ...$('split-members').querySelectorAll('input:checked')
    ];

    $('custom-splits').innerHTML = checked.map(c => {
        const old = existing.find(s => s.user_id === c.value);

        return `
            <div class="custom-line">
                <span>${escapeHTML(memberName(c.value))}</span>
                <input type="number"
                       min="0"
                       step="0.01"
                       data-custom="${escapeHTML(c.value)}"
                       value="${old ? old.amount_paisa / 100 : ''}"
                       placeholder="PKR amount">
            </div>
        `;
    }).join('');
}


// Save expense
$('expense-form').addEventListener('submit', async e => {
    e.preventDefault();

    showError('expense-message', '');

    const total = toPaisa($('expense-amount').value);

    const selected = [
        ...$('split-members').querySelectorAll('input:checked')
    ].map(c => c.value);

    if (!Number.isSafeInteger(total) || total <= 0 || !selected.length) {
        showError(
            'expense-message',
            'Enter a valid amount and select at least one member.'
        );
        return;
    }

    let amounts;

    if ($('split-type').value === 'equal') {
        amounts = centsSplit(total, selected.length);
    } else {
        const inputs = [...document.querySelectorAll('input[data-custom]')];

        amounts = selected.map(id =>
            toPaisa(inputs.find(i => i.dataset.custom === id)?.value || 0)
        );

        if (
            amounts.some(x => !Number.isSafeInteger(x) || x < 0) ||
            amounts.reduce((a, b) => a + b, 0) !== total
        ) {
            showError(
                'expense-message',
                'Custom split amounts must add up exactly to the total.'
            );
            return;
        }
    }

    const payload = {
        description: $('expense-description').value.trim(),
        amount_paisa: total,
        expense_date: $('expense-date').value,
        category: $('expense-category').value,
        paid_by: $('expense-payer').value,
        split_type: $('split-type').value,
        splits: selected.map((id, i) => ({
            user_id: id,
            amount_paisa: amounts[i]
        }))
    };

    const id = $('expense-id').value;

    try {
        if (id) {
            await api(`/expenses/${encodeURIComponent(id)}`, { method: 'PUT', body: payload });
        } else {
            await api(`/groups/${encodeURIComponent(activeGroup.id)}/expenses`, { method: 'POST', body: payload });
        }
    } catch (error) {
        showError('expense-message', error.message);
        return;
    }

    $('expense-dialog').close();

    toast(id ? 'Expense updated' : 'Expense added');

    await selectGroup(activeGroup);
});


// Delete expense
async function deleteExpense(id) {
    if (!confirm('Delete this expense? Group balances will be recalculated.')) {
        return;
    }

    try {
        await api(`/expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (error) {
        toast(error.message);
        return;
    }

    toast('Expense deleted');

    await selectGroup(activeGroup);
}


// Settlements
function openSettle() {
    const options = members.map(m => `
        <option value="${escapeHTML(m.user_id)}">
            ${escapeHTML(memberName(m.user_id))}
        </option>
    `).join('');

    $('settle-from').innerHTML = options;
    $('settle-to').innerHTML = options;

    // Pre-fill with the first suggested payment, if any
    const [first] = simplifyDebts(calculateBalances());

    if (first) {
        $('settle-from').value = first.from;
        $('settle-to').value = first.to;
        $('settle-amount').value = (first.amount / 100).toFixed(2);
    } else {
        $('settle-amount').value = '';
        if (members[1]) $('settle-to').value = members[1].user_id;
    }

    $('settle-date').value = today();
    showError('settle-message', '');

    $('settle-dialog').showModal();
}

$('settle-form').addEventListener('submit', async e => {
    e.preventDefault();

    const amount = toPaisa($('settle-amount').value);
    const from = $('settle-from').value;
    const to = $('settle-to').value;

    if (!Number.isSafeInteger(amount) || amount <= 0 || from === to) {
        showError(
            'settle-message',
            'Choose two different members and enter a valid amount.'
        );
        return;
    }

    try {
        await api(`/groups/${encodeURIComponent(activeGroup.id)}/settlements`, {
            method: 'POST',
            body: {
                paid_by: from,
                paid_to: to,
                amount_paisa: amount,
                settlement_date: $('settle-date').value
            }
        });
    } catch (error) {
        showError('settle-message', error.message);
        return;
    }

    $('settle-dialog').close();

    toast('Payment recorded');

    await selectGroup(activeGroup);
});


// Export group expenses and settlements to CSV
function exportGroupCSV() {
    if (!activeGroup) {
        toast('Please select a group first.');
        return;
    }

    const rows = [];

    rows.push([
        'Type',
        'Description',
        'Amount (PKR)',
        'Date',
        'Category',
        'Paid By',
        'Paid To',
        'Split Details'
    ]);

    expenses.forEach(e => {
        const splitDetails = (e.splits || []).map(s =>
            memberName(s.user_id) + ': PKR ' +
            (Number(s.amount_paisa) / 100).toFixed(2)
        ).join('; ');

        rows.push([
            'Expense',
            e.description,
            (Number(e.amount_paisa) / 100).toFixed(2),
            e.expense_date,
            e.category,
            memberName(e.paid_by),
            '',
            splitDetails
        ]);
    });

    settlements.forEach(s => {
        rows.push([
            'Settlement',
            'Payment',
            (Number(s.amount_paisa) / 100).toFixed(2),
            s.settlement_date,
            '',
            memberName(s.paid_by),
            memberName(s.paid_to),
            ''
        ]);
    });

    const csv = '﻿' + rows.map(row =>
        row.map(value =>
            '"' + String(value ?? '').replace(/"/g, '""') + '"'
        ).join(',')
    ).join('\n');

    const blob = new Blob([csv], {
        type: 'text/csv;charset=utf-8;'
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download =
        activeGroup.name.replace(/[^a-z0-9]/gi, '_') + '_expenses.csv';

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    setTimeout(() => URL.revokeObjectURL(url), 1000);

    toast('CSV exported successfully!');
}


// Spending charts
function renderCharts() {
    const categoryCanvas = $('category-chart');
    const monthlyCanvas = $('monthly-chart');

    if (!categoryCanvas || !monthlyCanvas) return;

    // Calculate spending by category
    const categoryTotals = {};

    expenses.forEach(e => {
        const category = e.category || 'Other';

        categoryTotals[category] =
            (categoryTotals[category] || 0) +
            Number(e.amount_paisa) / 100;
    });

    // Calculate spending by month
    const monthlyTotals = {};

    expenses.forEach(e => {
        const month = e.expense_date.slice(0, 7);

        monthlyTotals[month] =
            (monthlyTotals[month] || 0) +
            Number(e.amount_paisa) / 100;
    });

    const categoryLabels = Object.keys(categoryTotals);
    const categoryValues = Object.values(categoryTotals);

    const months = Object.keys(monthlyTotals).sort();

    const monthlyLabels = months.map(month => {
        const [year, monthNumber] = month.split('-');

        return new Date(
            Number(year),
            Number(monthNumber) - 1
        ).toLocaleString('en', {
            month: 'short',
            year: 'numeric'
        });
    });

    const monthlyValues = months.map(month => monthlyTotals[month]);

    // Remove previous charts
    if (categoryChart) {
        categoryChart.destroy();
    }

    if (monthlyChart) {
        monthlyChart.destroy();
    }

    // Category chart
    categoryChart = new Chart(categoryCanvas, {
        type: 'doughnut',

        data: {
            labels: categoryLabels,

            datasets: [{
                label: 'Spending (PKR)',
                data: categoryValues
            }]
        },

        options: {
            responsive: true,
            maintainAspectRatio: false,

            plugins: {
                legend: {
                    position: 'bottom'
                },

                tooltip: {
                    callbacks: {
                        label: function (context) {
                            return context.label + ': PKR ' +
                                context.parsed.toFixed(2);
                        }
                    }
                }
            }
        }
    });

    // Monthly chart
    monthlyChart = new Chart(monthlyCanvas, {
        type: 'bar',

        data: {
            labels: monthlyLabels,

            datasets: [{
                label: 'Monthly Spending (PKR)',
                data: monthlyValues
            }]
        },

        options: {
            responsive: true,
            maintainAspectRatio: false,

            scales: {
                y: {
                    beginAtZero: true,

                    title: {
                        display: true,
                        text: 'Amount (PKR)'
                    }
                }
            }
        }
    });
}


// Update dashboard summary
function updateOverview() {
    $('total-spending').textContent = money(
        expenses.reduce(
            (sum, e) => sum + Number(e.amount_paisa),
            0
        )
    );

    if (activeGroup && currentUser) {
        const balances = calculateBalances();
        const balance = balances[currentUser.id] || 0;

        $('you-are-owed').textContent =
            money(Math.max(0, balance));

        $('you-owe').textContent =
            money(Math.max(0, -balance));
    } else {
        $('you-are-owed').textContent = money(0);
        $('you-owe').textContent = money(0);
    }
}


// Join group using invitation link.
// The code is remembered so it survives the sign-up → confirm email round trip.
function rememberInviteFromURL() {
    const code = new URLSearchParams(location.search).get('join');

    if (code) {
        localStorage.setItem(PENDING_JOIN_KEY, code);
        history.replaceState({}, '', location.pathname + location.hash);
    }
}

async function joinFromInvite() {
    const code = localStorage.getItem(PENDING_JOIN_KEY);

    if (!code || !currentUser) return;

    localStorage.removeItem(PENDING_JOIN_KEY);

    try {
        const group = await api('/join', { method: 'POST', body: { code } });

        toast(`You joined ${group.name}`);

        activeGroup = group;
        await loadGroups();
    } catch (error) {
        toast(`Could not join group: ${error.message}`);
    }
}


// Close buttons (× and Cancel) inside dialogs
document.querySelectorAll('[data-close-dialog]').forEach(btn => {
    btn.addEventListener('click', () => {
        btn.closest('dialog')?.close();
    });
});


// Start application
rememberInviteFromURL();
loadSession();
