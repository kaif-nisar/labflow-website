async function loadFranchisees() {
    
    try {
        // Accounts created by the signed-in account (staff: by their parent).
        const response = await fetch(`${BASE_URL}/api/v1/user/franchisee-data`, {
            method: 'GET',
            headers: { 'Content-Type': 'application/json' },
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.message || `Failed to load franchisees: ${response.status}`);
        }

        const franchiseeDropdown = document.getElementById('franchisee');
        const selected = franchiseeDropdown.value;
        const list = Array.isArray(data.franchisees) ? data.franchisees : [];
        window.__acFranchisees = list;
        franchiseeDropdown.innerHTML = '<option value="">-- Select Franchisee --</option>';
        list.forEach(franchisee => {
            const option = document.createElement('option');
            option.value = franchisee._id;
            option.textContent = `${franchisee.fullName || franchisee.username} (${franchisee.username || franchisee.email})`;
            franchiseeDropdown.appendChild(option);
        });
        if (selected && list.some((f) => String(f._id) === String(selected))) {
            franchiseeDropdown.value = selected;
        }
        if (!list.length) {
            document.getElementById('acDetails').innerHTML = '<p>No franchise accounts yet. Create one in Add Franchise.</p>';
        } else {
            showSelectedFranchisee();
        }
    } catch (error) {
        console.error('Error loading franchisees:', error);
        alert('Failed to load franchisees. Please try again.');
    }
}

function showSelectedFranchisee() {
    const box = document.getElementById('acDetails');
    if (!box) return;
    const id = document.getElementById('franchisee').value;
    const row = (window.__acFranchisees || []).find((f) => String(f._id) === String(id));
    if (!row) {
        box.innerHTML = '<p>Select a franchise to see its wallet.</p>';
        return;
    }
    const money = (value) => 'Rs. ' + Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const safe = (value) => String(value == null ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    box.innerHTML =
        '<p><b>' + safe(row.fullName || row.username) + '</b><br>' + safe(row.username || '') + '</p>' +
        '<p>Wallet balance: <b style="color:' + (Number(row.bookingWallet) < 0 ? '#b91c1c' : '#15803d') + '">' + money(row.bookingWallet) + '</b></p>' +
        (row.overdraftAllowed ? '<p>Overdraft limit: ' + money(row.overdraftLimit) + '</p>' : '') +
        (row.isActive === false ? '<p style="color:#b91c1c"><b>Inactive account</b></p>' : '');
}

var acBusy = false;
async function submitTransaction() {
    const franchiseeId = document.getElementById('franchisee').value;
    const transactionType = document.getElementById('transaction-type').value;
    const credits = document.getElementById('credits').value;
    const remarks = document.getElementById('remarks').value;
    const amount = Math.round(Number(credits) * 100) / 100;

    if (!franchiseeId || !credits) {
        return alert('Please fill in all required fields.');
    }
    if (!Number.isFinite(amount) || amount <= 0) {
        return alert('Enter an amount greater than 0.');
    }
    if (acBusy) return;
    const row = (window.__acFranchisees || []).find((f) => String(f._id) === String(franchiseeId));
    const name = row ? (row.fullName || row.username) : 'this franchise';
    const question = transactionType === 'Debit'
        ? `Take back Rs. ${amount} from ${name} to your wallet?`
        : `Send Rs. ${amount} from your wallet to ${name}?`;
    if (!confirm(question)) return;

    const button = document.getElementById('btn-submit');
    acBusy = true;
    if (button) button.disabled = true;
    try {
        const response = await fetch(`${BASE_URL}/api/v1/user/super-send-to-franchisee`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${localStorage.getItem('token')}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                franchiseeId,
                transactionType,
                amount,
                remarks
            }),
        });

        const data = await response.json().catch(() => ({}));
        if (response.ok && data.success) {
            const wallets = data.data || {};
            alert(`${data.message || 'Transaction successful'}\n\nYour wallet: Rs. ${wallets.myWallet}\n${name}: Rs. ${wallets.targetWallet}`);
            document.getElementById('credits').value = '';
            document.getElementById('remarks').value = '';
            loadFranchisees(); // Refresh balances
        } else {
            alert(data.message || 'Failed to complete transaction.');
        }
    } catch (error) {
        console.error('Error submitting transaction:', error);
        alert('An error occurred while processing the transaction.');
    } finally {
        acBusy = false;
        if (button) button.disabled = false;
    }
}

document.getElementById('btn-submit').addEventListener('click', submitTransaction);
document.getElementById('franchisee').addEventListener('change', showSelectedFranchisee);

// Load franchisees on page load
loadFranchisees();