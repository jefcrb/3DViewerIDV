import { registry } from './registry.js';
import { selectTarget } from './editorMode.js';
import { applyRegistrySlotsToCharacterPositions } from '../scene/loader.js';
import { t } from '../i18n.js';
import { linkedAnimationsHtml } from './linkedAnimations.js';

function slotRow(spec) {
    const row = document.createElement('div');
    row.className = 'editor-row';
    row.dataset.id = spec.id;

    row.innerHTML = `
        <div class="row-head">
            <strong>${spec.role}</strong>
            <button class="select-btn">⊕</button>
            <button class="remove-btn">×</button>
        </div>
        <div class="row-body">
            <label>${t('characters.position')}
                <input type="number" step="0.1" value="${spec.position[0]}" class="pos-x">
                <input type="number" step="0.1" value="${spec.position[1]}" class="pos-y">
                <input type="number" step="0.1" value="${spec.position[2]}" class="pos-z">
            </label>
            <label>${t('characters.rotation')}
                <input type="number" step="0.01" value="${spec.rotation[0]}" class="rot-x">
                <input type="number" step="0.01" value="${spec.rotation[1]}" class="rot-y">
                <input type="number" step="0.01" value="${spec.rotation[2]}" class="rot-z">
            </label>
            <label>${t('characters.scale')}
                <input type="number" step="0.05" min="0.01" value="${spec.scale[0]}" class="scl-uniform">
            </label>
            <label>${t('characters.delay')}
                <input type="number" step="0.1" min="0" value="${spec.pickDelay ?? 0}" class="pick-delay">
            </label>
        </div>
        ${linkedAnimationsHtml(`slot:${spec.id}`)}
    `;

    row.querySelector('.select-btn').onclick = () => selectTarget(`slot:${spec.id}`);
    row.querySelector('.remove-btn').onclick = () => registry.removeSlot(spec.id);

    const onChange = () => {
        const u = parseFloat(row.querySelector('.scl-uniform').value);
        registry.updateSlot(spec.id, {
            position: [
                parseFloat(row.querySelector('.pos-x').value),
                parseFloat(row.querySelector('.pos-y').value),
                parseFloat(row.querySelector('.pos-z').value)
            ],
            rotation: [
                parseFloat(row.querySelector('.rot-x').value),
                parseFloat(row.querySelector('.rot-y').value),
                parseFloat(row.querySelector('.rot-z').value)
            ],
            scale: [u, u, u],
            pickDelay: parseFloat(row.querySelector('.pick-delay').value) || 0
        });
        applyRegistrySlotsToCharacterPositions(registry);
    };

    row.querySelectorAll('input').forEach(el => {
        el.oninput = onChange;
    });

    return row;
}

export function renderSlotsPanel() {
    const pane = document.querySelector('.tab-pane[data-tab="slots"]');
    if (!pane) return;
    pane.innerHTML = '';

    const list = document.createElement('div');
    list.className = 'editor-list';
    registry.listSlots().forEach(spec => list.appendChild(slotRow(spec)));
    pane.appendChild(list);

    const available = registry.availableRoles();
    const addBar = document.createElement('div');
    addBar.className = 'add-bar';
    if (available.length === 0) {
        addBar.innerHTML = `<span style="color:#b3b3b3; flex:1; font-size:11px;">${t('characters.allInUse')}</span>`;
    } else {
        addBar.innerHTML = `
            <select id="newSlotRole">${available.map(r => `<option value="${r}">${r}</option>`).join('')}</select>
            <button id="addSlotBtn">${t('characters.addCharacter')}</button>
        `;
        addBar.querySelector('#addSlotBtn').onclick = () => {
            const role = addBar.querySelector('#newSlotRole').value;
            const id = registry.addSlot({ role, label: role, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
            applyRegistrySlotsToCharacterPositions(registry);
            if (id) selectTarget(`slot:${id}`);
        };
    }
    pane.appendChild(addBar);
}
