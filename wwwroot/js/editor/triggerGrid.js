import { CHARACTER_SUBJECTS, CHARACTER_EVENTS, isCharacterTrigger, listTriggerGroups, eventLabel } from '../animation/triggers.js';
import { t } from '../i18n.js';

// Trigger picker used by sequences and clips. Character triggers (who x what) are a grid; every
// other trigger (scene, host-defined, custom) is added from a grouped dropdown and shown as a
// removable chip, so the list can grow without the panel growing with it.
// Every chosen trigger is a checked `input[data-kind]` inside `.trigger-list`; wireTriggerPickers
// reads them back.

function groupLabel(group) {
    const key = `triggerGroups.${group}`;
    const val = t(key);
    return val === key ? group : val;
}

function chip(kind, id) {
    return `<label class="trigger-chip" title="${id}">
        <input type="checkbox" data-kind="${kind}" value="${id}" checked hidden>
        ${eventLabel(id)}<span class="chip-x" aria-hidden="true">×</span>
    </label>`;
}

export function triggerGridHtml(kind, current) {
    const box = id => `<input type="checkbox" data-kind="${kind}" value="${id}" title="${eventLabel(id)}" ${current.includes(id) ? 'checked' : ''}>`;
    const rows = CHARACTER_SUBJECTS.map(subject => `
        <span class="tg-row-label">${t(`triggerGrid.row.${subject}`)}</span>
        ${CHARACTER_EVENTS.map(ev => `<label class="tg-cell">${box(`${subject}_${ev}`)}</label>`).join('')}`).join('');

    const others = current.filter(id => !isCharacterTrigger(id));
    const groups = listTriggerGroups(current);
    const options = groups.map(g => `
        <optgroup label="${groupLabel(g.group)}">
            ${g.triggers.filter(d => !current.includes(d.id)).map(d => `<option value="${d.id}">${eventLabel(d.id)}</option>`).join('')}
        </optgroup>`).join('');

    return `
        <div class="trigger-grid" style="--tg-cols:${CHARACTER_EVENTS.length}">
            <span></span>
            ${CHARACTER_EVENTS.map(ev => `<span class="tg-col-label">${t(`triggerGrid.col.${ev}`)}</span>`).join('')}
            ${rows}
        </div>
        <div class="trigger-chips">
            ${others.map(id => chip(kind, id)).join('')}
            <select class="trigger-add" data-kind="${kind}">
                <option value="">${t('triggerPicker.add')}</option>
                ${options}
            </select>
        </div>`;
}

// onChange(kind, ids) fires with the full list for that kind whenever the user edits it.
export function wireTriggerPickers(root, onChange) {
    const emit = (kind) => onChange(kind, [...new Set(Array.from(
        root.querySelectorAll(`.trigger-list input[data-kind="${kind}"]:checked`)
    ).map(el => el.value))]);

    root.querySelectorAll('.trigger-list input[type="checkbox"]').forEach(cb => {
        cb.onchange = () => {
            // Unchecking a chip removes it.
            if (!cb.checked && cb.closest('.trigger-chip')) cb.closest('.trigger-chip').remove();
            emit(cb.dataset.kind);
        };
    });
    root.querySelectorAll('.trigger-add').forEach(sel => {
        sel.onchange = () => {
            const id = sel.value;
            if (!id) return;
            const kind = sel.dataset.kind;
            sel.insertAdjacentHTML('beforebegin', chip(kind, id));
            const input = sel.previousElementSibling.querySelector('input');
            input.onchange = () => { input.closest('.trigger-chip').remove(); emit(kind); };
            sel.querySelector(`option[value="${CSS.escape(id)}"]`)?.remove();
            sel.value = '';
            emit(kind);
        };
    });
}
