// Monochrome line icons for the trigger picker's broad triggers (24x24, stroke = currentColor).
// Original artwork in a light Identity V spirit: character triggers use a top-hatted survivor
// (PERSON) with an event badge. To use an official icon instead, replace PERSON's markup.


// Character triggers: the survivor shifted left with an event badge bottom-right.
const PERSON = '<circle cx="9.5" cy="8.5" r="3"/><path d="M3 20c0-3.6 2.9-6.5 6.5-6.5 1.2 0 2.3.3 3.3.9"/><path d="M6.3 5.7h6.4M8 5.7V3h3v2.7"/>';
const BADGES = {
    selected: '<path d="M15 18.2l2 2 3.6-4.2"/>',
    changed: '<path d="M14.5 16.5h6.5l-1.6-1.6M21 19.8h-6.5l1.6 1.6"/>',
    deselected: '<path d="M14.8 18.3h6.4"/>',
    picking_started: '<circle cx="18" cy="18" r="3.6"/><path d="M18 16.2v2l1.3.9"/>',
    picking_ended: '<path d="M15.2 22v-7.5M15.2 14.5h5.3l-1.3 1.7 1.3 1.7h-5.3"/>'
};

const GROUPS = {
    scene: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.3v5.4l4.6-2.7z"/>',
    phase: '<path d="M8 6h12M8 12h12M8 18h8"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
    bans: '<circle cx="12" cy="12" r="8"/><path d="M6.4 6.4l11.2 11.2"/>',
    map: '<path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/>',
    round: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" stroke="none" opacity=".35"/>',
    score: '<path d="M8 4h8v4.5a4 4 0 0 1-8 0z"/><path d="M8 6H5.2a3 3 0 0 0 3 4M16 6h2.8a3 3 0 0 1-3 4"/><path d="M12 12.5V16M9 20h6M10 16h4v4h-4z"/>',
    game: '<circle cx="12" cy="13" r="7"/><path d="M12 9.2V13l2.6 1.9M10 3h4M12 3v3"/>',
    animation: '<path d="M5 21V4M5 4h12l-2.5 3.5L17 11H5"/><path d="M8 4v7M11 4v7M14 4v7" opacity=".55"/>',
    custom: '<path d="M12 3.5 19 12l-7 8.5L5 12z"/>'
};

function svg(inner, size) {
    return `<svg class="tp-icon" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}

// Icon for a broad trigger row ("char:<event>" or "group:<name>").
export function broadIcon(key, size = 18) {
    if (key.startsWith('char:')) return svg(PERSON + (BADGES[key.slice(5)] || ''), size);
    const group = key.slice('group:'.length);
    return svg(GROUPS[group] || GROUPS.custom, size);
}
