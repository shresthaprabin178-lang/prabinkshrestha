// ==========================================================================
// STATE
// ==========================================================================
let sidebarCollapsed = false;
let toolsMenuOpen    = false;
let mobileSidebarOpen = false;
let autoCollapsedForCivilEst = false;
let userSidebarCollapsedPreference = false;

const VIEW_LABELS = {
  profile:    'Profile',
  tools:      'Tools Hub',
  'steel-calc': 'Steel Section',
  'civil-est':  'Civil Estimator',
  letters:    'Letters',
  notes:      'Personal Notes',
  fitness:    'Fitness Tracker',
};

// ==========================================================================
// VIEW SWITCHING
// ==========================================================================
function switchView(viewName) {
  // Deactivate all nav items
  document.querySelectorAll('.nav-item, .nav-sub-item, .mobile-nav-item').forEach(el => el.classList.remove('active'));

  // Activate the matching nav item
  const navEl = document.getElementById(`nav-${viewName}`);
  if (navEl) navEl.classList.add('active');

  const mobileNavEl = document.getElementById(`bnav-${viewName}`);
  if (mobileNavEl) mobileNavEl.classList.add('active');

  // If a tool sub-item or tools hub is active, also highlight the group parent
  if (viewName === 'steel-calc' || viewName === 'civil-est' || viewName === 'tools') {
    const group = document.getElementById('nav-tools-group');
    if (group) group.classList.add('active');
    openToolsMenu(); // keep submenu open
  }

  // Deactivate all panels, activate target
  document.querySelectorAll('.view-panel').forEach(p => p.classList.remove('active'));
  const panel = document.getElementById(`view-${viewName}`);
  if (panel) {
    panel.classList.add('active');
    panel.scrollTop = 0;
  }

  // Update mobile topbar label
  const titleEl = document.getElementById('mobilePageTitle');
  if (titleEl) titleEl.textContent = VIEW_LABELS[viewName] || viewName;

  // Civil Estimator: collapse sidebar so iframe gets maximum space
  if (viewName === 'civil-est') {
    if (!sidebarCollapsed) {
      collapseSidebar();
      autoCollapsedForCivilEst = true;
    }
  } else if (autoCollapsedForCivilEst && !userSidebarCollapsedPreference) {
    expandSidebar();
    autoCollapsedForCivilEst = false;
  }

  // Refresh view-specific dynamic content
  if (viewName === 'notes' && typeof renderNotesList === 'function') {
    renderNotesList();
  } else if (viewName === 'letters' && typeof renderLettersList === 'function') {
    renderLettersList();
  } else if (viewName === 'fitness' && typeof renderFitness === 'function') {
    renderFitness();
  }

  // Close mobile sidebar
  closeMobileSidebar();
}

// ==========================================================================
// SIDEBAR COLLAPSE (DESKTOP)
// ==========================================================================
function collapseSidebar() {
  sidebarCollapsed = true;
  const sidebar = document.getElementById('appSidebar');
  const container = document.getElementById('appContainer');
  if (sidebar) sidebar.classList.add('collapsed');
  if (container) container.classList.add('sidebar-collapsed');

  // Flip chevron icon
  const btn = document.getElementById('sidebarCollapseBtn');
  if (btn) btn.classList.add('flipped');
}

function expandSidebar() {
  sidebarCollapsed = false;
  const sidebar = document.getElementById('appSidebar');
  const container = document.getElementById('appContainer');
  if (sidebar) sidebar.classList.remove('collapsed');
  if (container) container.classList.remove('sidebar-collapsed');

  const btn = document.getElementById('sidebarCollapseBtn');
  if (btn) btn.classList.remove('flipped');
}

function toggleSidebar() {
  if (sidebarCollapsed) {
    expandSidebar();
    userSidebarCollapsedPreference = false;
  } else {
    collapseSidebar();
    userSidebarCollapsedPreference = true;
  }
}

function handleToolsClick() {
  if (sidebarCollapsed) {
    expandSidebar();
    userSidebarCollapsedPreference = false;
  }
  toggleToolsMenu();
  switchView('tools');
}

// ==========================================================================
// TOOLS SUB-MENU
// ==========================================================================
function openToolsMenu() {
  toolsMenuOpen = true;
  const submenu = document.getElementById('toolsSubmenu');
  const group   = document.getElementById('nav-tools-group');
  if (submenu) submenu.classList.add('open');
  if (group)   group.classList.add('submenu-open');
}

function closeToolsMenu() {
  toolsMenuOpen = false;
  const submenu = document.getElementById('toolsSubmenu');
  const group   = document.getElementById('nav-tools-group');
  if (submenu) submenu.classList.remove('open');
  if (group)   group.classList.remove('submenu-open');
}

function toggleToolsMenu() {
  toolsMenuOpen ? closeToolsMenu() : openToolsMenu();
}

// ==========================================================================
// MOBILE SIDEBAR
// ==========================================================================
function toggleMobileSidebar() {
  mobileSidebarOpen ? closeMobileSidebar() : openMobileSidebar();
}

function openMobileSidebar() {
  mobileSidebarOpen = true;
  document.getElementById('appSidebar').classList.add('mobile-open');
  document.getElementById('sidebarOverlay').classList.add('visible');
  document.body.style.overflow = 'hidden';
}

function closeMobileSidebar() {
  mobileSidebarOpen = false;
  document.getElementById('appSidebar').classList.remove('mobile-open');
  document.getElementById('sidebarOverlay').classList.remove('visible');
  document.body.style.overflow = '';
}

// ==========================================================================
// THEME — persistent via localStorage, no-flash
// ==========================================================================
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('theme', theme);

  const darkBtn  = document.getElementById('theme-dark-btn');
  const lightBtn = document.getElementById('theme-light-btn');
  if (theme === 'dark') {
    darkBtn?.classList.add('active');
    lightBtn?.classList.remove('active');
  } else {
    lightBtn?.classList.add('active');
    darkBtn?.classList.remove('active');
  }

  // Update mobile icon
  const icon = document.getElementById('mobileThemeIcon');
  if (icon) {
    icon.innerHTML = theme === 'dark'
      ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>'
      : '<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>';
  }
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

// ==========================================================================
// RESPONSIVE: auto-collapse sidebar below 768 px
// ==========================================================================
const mq = window.matchMedia('(max-width: 768px)');

function handleBreakpoint(e) {
  const sidebar = document.getElementById('appSidebar');
  if (!sidebar) return;
  if (e.matches) {
    // mobile — sidebar driven by mobile-open class only
    sidebar.classList.remove('collapsed');
    sidebarCollapsed = false;
  } else {
    // desktop — close mobile sidebar if open
    closeMobileSidebar();
  }
}

mq.addEventListener('change', handleBreakpoint);

// ==========================================================================
// LAST PUSHED TIMESTAMP (Live GitHub Commit Date in Nepal Standard Time)
// ==========================================================================
async function updateLastPushedTimestamp() {
  const el = document.getElementById('lastPushedStamp');
  if (!el) return;

  try {
    const res = await fetch('https://api.github.com/repos/shresthaprabin178-lang/prabinkshrestha/commits/main', {
      headers: { 'Accept': 'application/vnd.github.v3+json' }
    });
    if (!res.ok) throw new Error('GitHub API ' + res.status);
    const data = await res.json();
    const isoDate = data.commit?.committer?.date || data.commit?.author?.date;
    if (isoDate) {
      const d = new Date(isoDate);
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kathmandu',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      }).formatToParts(d);

      const m = {};
      parts.forEach(p => { m[p.type] = p.value; });
      el.textContent = `${m.year}-${m.month}-${m.day} ${m.hour}:${m.minute}:${m.second} NPT`;
      return;
    }
  } catch (err) {
    console.info('Could not retrieve live commit timestamp:', err);
    if (el.textContent === 'Loading...') {
      el.textContent = new Date().toISOString().slice(0, 10) + ' NPT';
    }
  }
}

// ==========================================================================
// INIT
// ==========================================================================
window.addEventListener('DOMContentLoaded', () => {
  // Sync theme toggle buttons with the theme already set by the inline script
  const saved = localStorage.getItem('theme') || 'dark';
  applyTheme(saved);

  // Start on profile
  switchView('profile');

  // Load latest pushed timestamp from GitHub
  updateLastPushedTimestamp();
});
