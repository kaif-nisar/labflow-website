(function(){
  const franchiseeSelect = document.getElementById('franchiseeSelect');
  const overdraftAllowedEl = document.getElementById('overdraftAllowed');
  const overdraftLimitEl = document.getElementById('overdraftLimit');
  const saveBtn = document.getElementById('saveBtn');
  const status = document.getElementById('status');
  const mainContent = document.getElementById('mainContent');
  const authAlert = document.getElementById('authAlert');
  const successAlert = document.getElementById('successAlert');

  const apiBase = '/api/v1/user';

  function setStatus(msg, ok){
    status.textContent = msg;
    status.style.color = ok ? 'green' : 'red';
  }

  function hideAlert() {
    successAlert.style.display = 'none';
  }

  // Check if current user has permission to manage overdraft
  async function checkPermission(){
    try {
      const res = await fetch(BASE_URL + apiBase + '/get-current-user', { credentials: 'include' });
      if(!res.ok) throw new Error('Failed to get user');
      const data = await res.json();
      const user = data?.data || data;

      // The lab always may; a franchise account needs the lab's permission.
      // Staff act for their parent account: the server decides for them.
      const allowed = user.role === 'admin' || user.role === 'staff' || Boolean(user.canManageOverdraft);
      if (!allowed) {
        authAlert.style.display = 'block';
        mainContent.style.display = 'none';
        return false;
      }

      mainContent.style.display = 'block';
      return true;
    } catch(e) {
      setStatus('Error checking permission: ' + e.message, false);
      return false;
    }
  }

  async function fetchFranchisees(){
    try{
      setStatus('Loading franchisees...', true);
      // Accounts created by the signed-in account (the server checks it).
      const res = await fetch(BASE_URL + apiBase + '/get-super-franchisee', { credentials: 'include' });
      const data = await res.json().catch(() => ({}));
      if(!res.ok) throw new Error(data?.message || 'Failed to load');
      const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data?.message) ? data.message : []);
      franchiseeSelect.innerHTML = '';
      if(list.length === 0){
        franchiseeSelect.innerHTML = '<option value="">(no franchisees)</option>';
        setStatus('No franchisees found', false);
        return;
      }
      list.forEach(f => {
        const opt = document.createElement('option');
        opt.value = f._id;
        opt.textContent = (f.fullName || f.username || f.email || f._id) + (f.username ? ' (' + f.username + ')' : '');
        opt.dataset.overdraftAllowed = f.overdraftAllowed ? '1' : '0';
        opt.dataset.overdraftLimit = f.overdraftLimit ?? 0;
        franchiseeSelect.appendChild(opt);
      });
      setStatus('Choose a franchisee to edit', true);
      // load first
      loadSelected();
    }catch(e){
      setStatus('Error loading franchisees: ' + e.message, false);
    }
  }

  function loadSelected(){
    const opt = franchiseeSelect.selectedOptions[0];
    if(!opt) return;
    overdraftAllowedEl.checked = opt.dataset.overdraftAllowed === '1';
    overdraftLimitEl.value = opt.dataset.overdraftLimit || '';
    setStatus('', true);
  }

  franchiseeSelect.addEventListener('change', loadSelected);

  saveBtn.addEventListener('click', async ()=>{
    const franchiseeId = franchiseeSelect.value;
    if(!franchiseeId){ setStatus('Select a franchisee first', false); return; }
    const limit = Number(overdraftLimitEl.value);
    if (overdraftAllowedEl.checked && (!Number.isFinite(limit) || limit <= 0)) {
      setStatus('Enter an overdraft limit greater than 0', false);
      return;
    }
    if (Number.isFinite(limit) && limit > 10000000) {
      setStatus('The overdraft limit cannot be more than Rs. 1,00,00,000', false);
      return;
    }
    const payload = {
      userId: franchiseeId,
      overdraftAllowed: !!overdraftAllowedEl.checked,
      overdraftLimit: overdraftAllowedEl.checked ? limit : 0
    };
    saveBtn.disabled = true;
    setStatus('Saving...', true);
    try{
      const res = await fetch( BASE_URL + apiBase + '/set-overdraft', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const json = await res.json().catch(() => ({}));
      if(!res.ok) throw new Error(json?.message || 'Save failed');
      setStatus('Saved successfully', true);
      // update option dataset from what the server saved
      const saved = json?.user || json?.data || {};
      const opt = franchiseeSelect.selectedOptions[0];
      if (opt) {
        opt.dataset.overdraftAllowed = (saved.overdraftAllowed ?? payload.overdraftAllowed) ? '1' : '0';
        opt.dataset.overdraftLimit = saved.overdraftLimit ?? payload.overdraftLimit;
      }
    }catch(e){
      setStatus('Error saving: ' + e.message, false);
    }finally{
      saveBtn.disabled = false;
    }
  });

  // initial: show the form only when this account may manage overdraft
  checkPermission().then((allowed) => {
    if (allowed) fetchFranchisees();
  });
})();