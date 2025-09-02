// public/delete-account/script.js

document.addEventListener('DOMContentLoaded', function() {
    const form = document.getElementById('deletionForm');
    const submitBtn = document.getElementById('submitBtn');
    const successMsg = document.getElementById('successMessage');
    const errorMsg = document.getElementById('errorMessage');

    // Form validation
    function validateForm(data) {
        const errors = [];
        
        if (!data.email || !isValidEmail(data.email)) {
            errors.push('Please provide a valid email address');
        }
        
        return errors;
    }

    function isValidEmail(email) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        return emailRegex.test(email);
    }

    function showMessage(element, message, isError = false) {
        element.textContent = message;
        element.style.display = 'block';
        
        // Hide other message type
        const otherMsg = isError ? successMsg : errorMsg;
        otherMsg.style.display = 'none';
        
        // Auto-hide after 10 seconds
        setTimeout(() => {
            element.style.display = 'none';
        }, 10000);
    }

    function setLoadingState(isLoading) {
        if (isLoading) {
            submitBtn.disabled = true;
            submitBtn.classList.add('loading');
            submitBtn.textContent = 'Processing Request...';
        } else {
            submitBtn.disabled = false;
            submitBtn.classList.remove('loading');
            submitBtn.textContent = 'Submit Deletion Request';
        }
    }

    // Form submission handler
    form.addEventListener('submit', async function(e) {
        e.preventDefault();
        
        // Hide previous messages
        successMsg.style.display = 'none';
        errorMsg.style.display = 'none';
        
        const formData = new FormData(this);
        const data = Object.fromEntries(formData);
        
        // Validate form
        const validationErrors = validateForm(data);
        if (validationErrors.length > 0) {
            showMessage(errorMsg, validationErrors.join('. '), true);
            return;
        }
        
        setLoadingState(true);

        console.log('====================================');
        console.log(data.email);
        console.log('====================================');
        
        try {
            const response = await fetch(`/api/users/${data.email}`, {
                method: 'DELETE',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json'
                },
                body: JSON.stringify(data)
            });
            
            const result = await response.json();
            
            if (!response.ok) {
                throw new Error(result.message || `Server error: ${response.status}`);
            }
            
            if (result.success) {
                let message = result.message;
                if (result.requestId) {
                    message += `\n\nReference ID: ${result.requestId}`;
                }
                
                showMessage(successMsg, message);
                form.reset();
                
                // Scroll to success message
                successMsg.scrollIntoView({ behavior: 'smooth' });
                
            } else {
                throw new Error(result.message || 'Request failed');
            }
            
        } catch (error) {
            console.error('Deletion request error:', error);
            
            let errorMessage = 'An error occurred while processing your request. ';
            
            if (error.name === 'TypeError' && error.message.includes('fetch')) {
                errorMessage += 'Please check your internet connection and try again.';
            } else if (error.message.includes('timeout')) {
                errorMessage += 'Request timed out. Please try again.';
            } else {
                errorMessage += error.message;
            }
            
            showMessage(errorMsg, errorMessage, true);
        } finally {
            setLoadingState(false);
        }
    });

    // Real-time email validation
    const emailInput = document.getElementById('email');
    emailInput.addEventListener('blur', function() {
        if (this.value && !isValidEmail(this.value)) {
            this.style.borderColor = '#dc3545';
            this.style.boxShadow = '0 0 0 3px rgba(220, 53, 69, 0.1)';
        } else {
            this.style.borderColor = '';
            this.style.boxShadow = '';
        }
    });

    // Clear validation styling on input
    emailInput.addEventListener('input', function() {
        this.style.borderColor = '';
        this.style.boxShadow = '';
    });

    // Add subtle animations to form elements
    const formElements = document.querySelectorAll('input, textarea, select');
    formElements.forEach(element => {
        element.addEventListener('focus', function() {
            this.parentElement.style.transform = 'translateX(2px)';
        });
        
        element.addEventListener('blur', function() {
            this.parentElement.style.transform = '';
        });
    });

    // Add confirmation before submission
    form.addEventListener('submit', function(e) {
        const email = document.getElementById('email').value;
        
        if (email && !confirm(`Are you sure you want to delete the account associated with ${email}? This action cannot be undone.`)) {
            e.preventDefault();
            return false;
        }
    });
});

// Add some console info for developers
console.log('🗑️ Account Deletion Page Loaded');
console.log('API Endpoint: /api/delete-account');
console.log('For support, contact: support@yourapp.com');
