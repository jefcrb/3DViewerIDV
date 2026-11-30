import { STANDARD_EVENTS, eventLabel } from '../animation/triggers.js';
import { t } from '../i18n.js';

// Compact trigger picker: the 25 standard events as a who x what grid instead of a pill wall.
// Inputs keep the old shape (checkbox, data-kind, value = event id) so the panels' existing
// `.trigger-list input[type="checkbox"]` change handlers work unchanged.

const ROWS = ['hunter', 'survivor_1', 'survivor_2', 'survivor_3', 'survivor_4', 'survivor_any'];
const COLS = ['selected', 'deselected', 'picking_started', 'picking_ended'];

function box(kind, id, current, title) {
    return `<input type="checkbox" data-kind="${kind}" value="${id}" title="${title}" ${current.includes(id) ? 'checked' : ''}>`;
}

export function triggerGridHtml(kind, current, events) {
    const cells = ROWS.map(row => `
        <span class="tg-row-label">${t(`triggerGrid.row.${row}`)}</span>
        ${COLS.map(col => {
            const id = `${row}_${col}`;
            return `<label class="tg-cell">${box(kind, id, current, eventLabel(id))}</label>`;
        }).join('')}`).join('');

    // Events that aren't part of the grid (user-defined ones) keep the pill style.
    const extra = events.filter(e => e !== 'scene_loaded' && !STANDARD_EVENTS.includes(e));

    return `
        <label class="trigger-pill tg-scene">${box(kind, 'scene_loaded', current, eventLabel('scene_loaded'))} ${eventLabel('scene_loaded')}</label>
        <div class="trigger-grid">
            <span></span>
            ${COLS.map(col => `<span class="tg-col-label">${t(`triggerGrid.col.${col}`)}</span>`).join('')}
            ${cells}
        </div>
        ${extra.map(e => `<label class="trigger-pill">${box(kind, e, current, e)} ${eventLabel(e)}</label>`).join('')}`;
}
