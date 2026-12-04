import { sequencer } from '../animation/sequencer.js';
import { eventLabel, playSequence, stopSequence } from '../animation/triggers.js';
import { revealSequence } from './animationsPanel.js';
import { t } from '../i18n.js';

// Compact "animations on this object" list for the Lights, Camera and Characters tabs: one line
// per sequence that animates the object (play/stop, name -> opens it in the Animations tab,
// what triggers it). Rows only contain a placeholder; this module fills and refreshes them.

const MAX_TRIGGERS_SHOWN = 2;

function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function triggerSummary(seq) {
    const labels = (seq.triggers || []).map(eventLabel);
    if (!labels.length) return t('linkedAnims.manual');
    const shown = labels.slice(0, MAX_TRIGGERS_SHOWN).join(', ');
    return labels.length > MAX_TRIGGERS_SHOWN ? `${shown} +${labels.length - MAX_TRIGGERS_SHOWN}` : shown;
}

function innerHtml(target) {
    const seqs = sequencer.listSequences().filter(s => s.targets[0] === target);
    if (!seqs.length) return '';
    return `<div class="la-title">${t('linkedAnims.title')}</div>` + seqs.map(s => {
        const playing = sequencer.isPlaying(s.id);
        const triggers = (s.triggers || []).map(eventLabel).join(', ');
        return `
        <div class="la-item" data-seq="${s.id}">
            <button type="button" class="play-btn la-play" title="${playing ? t('animations.stopTitle') : t('animations.playTitle')}">${playing ? '■' : '▶'}</button>
            <button type="button" class="la-name" title="${t('linkedAnims.open')}">${escapeHtml(s.name)}</button>
            ${s.loop ? '<span class="la-loop" title="loop">↻</span>' : ''}
            <span class="la-triggers" title="${escapeHtml(triggers)}">${escapeHtml(triggerSummary(s))}</span>
        </div>`;
    }).join('');
}

// Placeholder for a row; filled immediately and kept up to date.
export function linkedAnimationsHtml(target) {
    return `<div class="linked-anims" data-target="${target}">${innerHtml(target)}</div>`;
}

function refreshAll() {
    document.querySelectorAll('.linked-anims[data-target]').forEach(el => {
        const html = innerHtml(el.dataset.target);
        if (el.innerHTML !== html) el.innerHTML = html;
    });
}

for (const ev of ['seq:add', 'seq:remove', 'seq:update', 'seq:play', 'seq:stop']) {
    sequencer.addEventListener(ev, refreshAll);
}

// One delegated handler for every list, so re-rendered rows need no wiring.
document.addEventListener('click', (e) => {
    const item = e.target.closest?.('.linked-anims .la-item');
    if (!item) return;
    const id = item.dataset.seq;
    if (e.target.closest('.la-play')) {
        if (sequencer.isPlaying(id)) stopSequence(id);
        else {
            const seq = sequencer.getSequence(id);
            playSequence(id, { iterationCount: seq?.loop ? Infinity : 1 });
        }
    } else if (e.target.closest('.la-name')) {
        revealSequence(id);
    }
});
