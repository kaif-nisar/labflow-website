// Function to handle the password change

async function changePassword() {
    // Get the values from the form fields
    const oldPassword = document.getElementById("old-password").value;
    const newPassword = document.getElementById("new-password").value;
    const confirmPassword = document.getElementById("confirm-password").value;
    
    // Validation for empty fields
    if (!oldPassword || !newPassword || !confirmPassword) {
        alert("Please fill all the fields.");
        return;
    }

    // Check if the new password and confirm password match
    if (newPassword !== confirmPassword) {
        alert("New password and confirm password do not match.");
        return;
    }
    if (newPassword.trim().length < 6) {
        alert("The new password must have at least 6 characters.");
        return;
    }
    if (newPassword === oldPassword) {
        alert("The new password must be different from the old one.");
        return;
    }

    // Prepare the data to be sent to the backend
    const data = {
        password: oldPassword,
        newPassword: newPassword,
        // You can also pass user ID or any other relevant data, for example:
    };
    // The server changes the signed-in account's own password only.
    let result = {};
    try {
        const response = await fetch(`${BASE_URL}/api/v1/user/change-password`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(data),
        });
        result = await response.json().catch(() => ({}));
    } catch (error) {
        alert("Could not reach the server. Please try again.");
        return;
    }
    if (result.success) {
        ["old-password", "new-password", "confirm-password"].forEach((id) => {
            const input = document.getElementById(id);
            if (input) input.value = "";
        });
        alert("Password changed successfully!");
    } else {
        alert("Failed to change password: " + (result.message || "Please try again."));
    }
}

// Event listener for the submit button
document.getElementById("btn-submit").addEventListener("click", changePassword);
