import { CHARACTER_SUBJECTS, CHARACTER_EVENTS, listTriggerGroups, eventLabel } from '../animation/triggers.js';
import { t } from '../i18n.js';
import { broadIcon } from './triggerIcons.js';

// Trigger picker used by sequences and clips. One uniform shape for every kind of trigger:
// pick a broad trigger ("Character selected", "BP phase", "Map", ...) from "+ Add trigger", and it
// becomes a row whose sub-options (Hunter, Survivor 1-4... / the individual phases...) are toggles.
// Each chosen trigger is a checked `input[data-kind]` inside the picker; the picker re-renders
// itself after every change, so rows that were just added stay visible until they're used.

// Rows the user added but hasn't picked anything in yet, per picker (owner + kind).
const openRows = new Map();

function openSet(owner, kind) {
    const key = `${owner}|${kind}`;
    if (!openRows.has(key)) openRows.set(key, new Set());
    return openRows.get(key);
}

function label(key, fallback) {
    const v = t(key);
    return v === key ? fallback : v;
}

// Broad triggers: character events (who as sub-options) first, then every registered group.
function broadTriggers(current, owner = '') {
    const character = CHARACTER_EVENTS.map(ev => ({
        key: `char:${ev}`,
        label: label(`triggerPicker.char.${ev}`, ev),
        items: CHARACTER_SUBJECTS.map(subject => ({ id: `${subject}_${ev}`, label: t(`triggerGrid.row.${subject}`) }))
    }));
    // A sequence finishing can't usefully start itself (that's what Loop is for).
    const self = owner.startsWith('seq:') ? `anim_finished:${owner.slice(4)}` : null;
    const other = listTriggerGroups(current).map(g => ({
        key: `group:${g.group}`,
        // A group with one trigger (e.g. Scene loaded) is named after that trigger.
        label: g.triggers.length === 1 && g.group !== 'animation'
            ? eventLabel(g.triggers[0].id) : label(`triggerGroups.${g.group}`, g.group),
        items: g.triggers.filter(d => d.id !== self).map(d => ({ id: d.id, label: eventLabel(d.id) }))
    })).filter(g => g.items.length > 0);
    return [...character, ...other];
}

function pickerInner(kind, current, owner) {
    const open = openSet(owner, kind);
    const groups = broadTriggers(current, owner);
    const shown = groups.filter(g => open.has(g.key) || g.items.some(i => current.includes(i.id)));
    const box = (id, checked, hidden) =>
        `<input type="checkbox" data-kind="${kind}" value="${id}" ${checked ? 'checked' : ''} ${hidden ? 'hidden' : ''}>`;

    const rows = shown.map(g => {
        // "Animation finished" always lists its animations, even when there's only one.
        const single = g.items.length === 1 && g.key !== 'group:animation';
        return `
        <div class="tp-row" data-group="${g.key}">
            <div class="tp-row-head">
                <span class="tp-row-label">${broadIcon(g.key)}<span>${g.label}</span></span>
                ${single ? box(g.items[0].id, true, true) : ''}
                <button type="button" class="tp-remove" title="${t('triggerPicker.remove')}">×</button>
            </div>
            ${single ? '' : `<div class="tp-items">${g.items.map(i =>
                `<label class="tp-item">${box(i.id, current.includes(i.id), true)}<span>${i.label}</span></label>`).join('')}</div>`}
        </div>`;
    }).join('');

    const addable = groups.filter(g => !shown.includes(g));
    // A custom menu rather than <select>: native options can't show the icons.
    return `${rows || ''}
        <div class="tp-add">
            <button type="button" class="tp-add-btn" ${addable.length ? '' : 'disabled'}>${t('triggerPicker.add')} ▾</button>
            <div class="tp-menu" hidden>
                ${addable.map(g => `<button type="button" class="tp-menu-item" data-group="${g.key}">${broadIcon(g.key)}<span>${g.label}</span></button>`).join('')}
            </div>
        </div>`;
}

export function triggerGridHtml(kind, current, owner = '') {
    return `<div class="tp" data-kind="${kind}" data-owner="${owner}">${pickerInner(kind, current, owner)}</div>`;
}

// onChange(kind, ids) fires with the full list for that kind whenever the user edits it.
export function wireTriggerPickers(root, onChange) {
    root.querySelectorAll('.tp').forEach(el => wirePicker(el, onChange));
}

function wirePicker(el, onChange) {
    const kind = el.dataset.kind;
    const owner = el.dataset.owner;
    const open = openSet(owner, kind);
    const selected = () => [...new Set([...el.querySelectorAll(`input[data-kind="${kind}"]:checked`)].map(i => i.value))];
    const commit = (ids) => {
        onChange(kind, ids);
        el.innerHTML = pickerInner(kind, ids, owner);
        wirePicker(el, onChange);
    };

    el.querySelectorAll('.tp-item input').forEach(cb => {
        cb.onchange = () => commit(selected());
    });
    el.querySelectorAll('.tp-remove').forEach(btn => {
        btn.onclick = () => {
            const row = btn.closest('.tp-row');
            open.delete(row.dataset.group);
            row.querySelectorAll('input').forEach(i => { i.checked = false; });
            commit(selected());
        };
    });
    const addBtn = el.querySelector('.tp-add-btn');
    const menu = el.querySelector('.tp-menu');
    if (!addBtn || !menu) return;
    const closeMenu = () => {
        menu.hidden = true;
        document.removeEventListener('pointerdown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
    };
    const onOutside = (e) => { if (!el.querySelector('.tp-add').contains(e.target)) closeMenu(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); } };
    addBtn.onclick = () => {
        if (!menu.hidden) { closeMenu(); return; }
        menu.hidden = false;
        // Fixed to the window: the editor panel's scroll area would clip an absolute menu.
        // Opens upwards when there's more room above the button than below it.
        const r = addBtn.getBoundingClientRect();
        const below = window.innerHeight - r.bottom - 8;
        const above = r.top - 8;
        const up = below < Math.min(menu.scrollHeight, 440) && above > below;
        menu.style.left = `${r.left}px`;
        menu.style.maxHeight = `${Math.min(440, up ? above : below)}px`;
        menu.style.top = up ? '' : `${r.bottom + 4}px`;
        menu.style.bottom = up ? `${window.innerHeight - r.top + 4}px` : '';
        document.addEventListener('pointerdown', onOutside, true);
        document.addEventListener('keydown', onKey, true);
    };
    menu.querySelectorAll('.tp-menu-item').forEach(item => {
        item.onclick = () => {
            const key = item.dataset.group;
            closeMenu();
            const group = broadTriggers(selected(), owner).find(g => g.key === key);
            open.add(key);
            // A broad trigger with a single option is chosen as soon as it's added.
            const ids = selected();
            if (group && group.items.length === 1) ids.push(group.items[0].id);
            commit(ids);
        };
    });
}
