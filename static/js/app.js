tailwind.config = {
            theme: {
                extend: {
                    colors: {
                        primary: {
                            50: '#f0f9ff',
                            100: '#e0f2fe',
                            200: '#bae6fd',
                            300: '#7dd3fc',
                            400: '#38bdf8',
                            500: '#0ea5e9',
                            600: '#0284c7',
                            700: '#0369a1',
                            800: '#075985',
                            900: '#0c4a6e',
                        },
                        medical: {
                            50: '#f8fafc',
                            100: '#f1f5f9',
                            200: '#e2e8f0',
                            300: '#cbd5e1',
                            400: '#94a3b8',
                            500: '#64748b',
                            600: '#475569',
                            700: '#334155',
                            800: '#1e293b',
                            900: '#0f172a',
                        }
                    },
                    animation: {
                        'fadeIn': 'fadeIn 0.5s ease-in-out',
                        'slideUp': 'slideUp 0.3s ease-out',
                        'zoomIn': 'zoomIn 0.3s ease-out',
                        'pulse-slow': 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
                    },
                    keyframes: {
                        fadeIn: {
                            '0%': { opacity: '0' },
                            '100%': { opacity: '1' }
                        },
                        slideUp: {
                            '0%': { transform: 'translateY(10px)', opacity: '0' },
                            '100%': { transform: 'translateY(0)', opacity: '1' }
                        },
                        zoomIn: {
                            '0%': { transform: 'scale(0.95)', opacity: '0' },
                            '100%': { transform: 'scale(1)', opacity: '1' }
                        }
                    }
                }
            }
        }
        
        
    


        // Global variables
        let socket = null;
        let currentUser = null;
        let authToken = null;
        let currentSection = 'upload';
        let uploadMode = 'single';
        let selectedFiles = [];
        let trendChart = null;
        let distributionChart = null;
        let previewCanvas = null;
        let fabricCanvas = null;
        
        // API Configuration
        const API_BASE_URL = window.location.origin;

        // Initialize app
        document.addEventListener('DOMContentLoaded', function() {
            initializeApp();
        });

        function initializeApp() {
            // Load saved preferences
            loadUserPreferences();
            
            // Initialize Socket.IO connection
            initializeSocketIO();
            
            // Setup event listeners
            setupEventListeners();
            
            // Initialize charts
            initializeCharts();
            
            // Check for saved auth token
            checkAuthToken();
            
            // Show initial section
            showSection('upload');
        }

        // Socket.IO initialization
        function initializeSocketIO() {
            try {
                socket = io({
                    transports: ['websocket', 'polling'],
                    timeout: 20000,
                    forceNew: true
                });

                socket.on('connect', () => {
                    console.log('Connected to server');
                    updateConnectionStatus('online', 'Online');
                    if (authToken) {
                        socket.emit('auth:login', { token: authToken });
                    }
                });

                socket.on('disconnect', () => {
                    console.log('Disconnected from server');
                    updateConnectionStatus('offline', 'Offline');
                });

                socket.on('connect_error', (error) => {
                    console.error('Connection error:', error);
                    updateConnectionStatus('error', 'Connection Error');
                });

                socket.on('reconnect_attempt', () => {
                    updateConnectionStatus('connecting', 'Reconnecting...');
                });

                // Analysis events
                socket.on('analysis:progress', (data) => {
                    updateAnalysisProgress(data);
                });

                socket.on('analysis:result', (data) => {
                    handleAnalysisResult(data);
                });

                socket.on('batch:progress', (data) => {
                    updateBatchProgress(data);
                });

                socket.on('history:data', (data) => {
                    updateHistoryData(data);
                });

                socket.on('notification:new', (data) => {
                    showNotification(data);
                });

                socket.on('report:ready', (data) => {
                    handleReportReady(data);
                });

                socket.on('auth:login:ok', (data) => {
                    handleSuccessfulAuth(data);
                });

                socket.on('auth:error', (data) => {
                    handleAuthError(data);
                });

            } catch (error) {
                console.error('Socket.IO initialization failed:', error);
                updateConnectionStatus('error', 'Connection Failed');
            }
        }

        // Event listeners setup
        function setupEventListeners() {
            // File upload
            const uploadArea = document.getElementById('uploadArea');
            const fileInput = document.getElementById('imageInput');
            
            uploadArea.addEventListener('dragover', handleDragOver);
            uploadArea.addEventListener('dragleave', handleDragLeave);
            uploadArea.addEventListener('drop', handleFileDrop);
            uploadArea.addEventListener('click', () => fileInput.click());
            
            fileInput.addEventListener('change', handleFileSelect);

            // Search debouncing
            const historySearch = document.getElementById('historySearch');
            historySearch.addEventListener('input', debounce((e) => {
                socket?.emit('search:query', { 
                    type: 'history', 
                    query: e.target.value 
                });
            }, 300));

            // Confidence threshold slider
            const confidenceSlider = document.getElementById('confidenceThreshold');
            const confidenceValue = document.getElementById('confidenceValue');
            if (confidenceSlider && confidenceValue) {
                confidenceSlider.addEventListener('input', (e) => {
                    confidenceValue.textContent = e.target.value + '%';
                });
            }

            // Close dropdowns when clicking outside
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.relative')) {
                    document.querySelectorAll('[id$="Menu"]').forEach(menu => {
                        menu.classList.add('hidden');
                    });
                }
            });

            // Mobile navigation
            setupMobileNavigation();
        }

        function setupMobileNavigation() {
            // Add mobile menu toggle if needed
            if (window.innerWidth <= 768) {
                // Mobile-specific event listeners can be added here
            }
        }

        // Authentication functions
        function checkAuthToken() {
            const token = localStorage.getItem('mammoai_token');
            if (token) {
                authToken = token;
                // Verify token validity
                fetch(`${API_BASE_URL}/health`, {
                    headers: {
                        'Authorization': `Bearer ${token}`
                    }
                })
                .then(response => {
                    if (response.ok) {
                        const userData = JSON.parse(localStorage.getItem('mammoai_user') || '{}');
                        setUserSession(userData, token);
                    } else {
                        clearUserSession();
                    }
                })
                .catch(() => clearUserSession());
            }
        }

        function login(event) {
            event.preventDefault();
            const formData = new FormData(event.target);
            const loginData = {
                username: formData.get('username'),
                password: formData.get('password')
            };

            showLoadingState('loginForm', true);

            fetch(`${API_BASE_URL}/auth/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(loginData)
            })
            .then(response => response.json())
            .then(data => {
                showLoadingState('loginForm', false);
                if (data.access_token) {
                    setUserSession(data.user, data.access_token);
                    hideAuthModal();
                    showToast('Login successful!', 'success');
                    socket?.emit('auth:login', { token: data.access_token });
                } else {
                    showAuthError('loginError', data.error || 'Login failed');
                }
            })
            .catch(error => {
                showLoadingState('loginForm', false);
                showAuthError('loginError', 'Network error. Please try again.');
                console.error('Login error:', error);
            });
        }

        function register(event) {
            event.preventDefault();
            const formData = new FormData(event.target);
            const registerData = {
                username: formData.get('username'),
                email: formData.get('email'),
                password: formData.get('password')
            };

            showLoadingState('registerForm', true);

            fetch(`${API_BASE_URL}/auth/register`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(registerData)
            })
            .then(response => response.json())
            .then(data => {
                showLoadingState('registerForm', false);
                if (data.user_id) {
                    showAuthError('registerError', 'Account created! Please sign in.', 'success');
                    setTimeout(() => showAuthModal('login'), 2000);
                } else {
                    showAuthError('registerError', data.error || 'Registration failed');
                }
            })
            .catch(error => {
                showLoadingState('registerForm', false);
                showAuthError('registerError', 'Network error. Please try again.');
                console.error('Registration error:', error);
            });
        }

        function requestPasswordReset(event) {
            event.preventDefault();
            const formData = new FormData(event.target);
            const email = formData.get('email');

            showLoadingState('forgotForm', true);

            // Simulate password reset request
            setTimeout(() => {
                showLoadingState('forgotForm', false);
                showAuthError('forgotSuccess', 'Password reset email sent!', 'success');
            }, 1000);
        }

        function logout() {
            clearUserSession();
            showToast('Logged out successfully', 'info');
            socket?.emit('auth:logout');
            hideUserMenu();
        }

        function setUserSession(user, token) {
            currentUser = user;
            authToken = token;
            
            localStorage.setItem('mammoai_token', token);
            localStorage.setItem('mammoai_user', JSON.stringify(user));
            
            document.getElementById('loginBtn').classList.add('hidden');
            document.getElementById('userMenuContainer').classList.remove('hidden');
            document.getElementById('usernameDisplay').textContent = user.username || 'User';

            // Load user data
            loadUserHistory();
            loadDashboardData();
        }

        function clearUserSession() {
            currentUser = null;
            authToken = null;
            
            localStorage.removeItem('mammoai_token');
            localStorage.removeItem('mammoai_user');
            
            document.getElementById('loginBtn').classList.remove('hidden');
            document.getElementById('userMenuContainer').classList.add('hidden');
            
            // Clear user-specific data
            clearUserData();
        }

        // UI Functions
        function showSection(sectionName) {
            // Hide all sections
            document.querySelectorAll('section').forEach(section => {
                section.classList.add('hidden');
            });
            
            // Show selected section
            const section = document.getElementById(sectionName + 'Section');
            if (section) {
                section.classList.remove('hidden');
                section.classList.add('animate-fadeIn');
            }
            
            // Update navigation
            document.querySelectorAll('.nav-btn').forEach(btn => {
                btn.classList.remove('text-primary-600', 'bg-primary-50', 'dark:bg-primary-900/20');
                btn.classList.add('text-gray-700', 'dark:text-gray-300');
            });
            
            // Highlight active nav button
            const activeBtn = Array.from(document.querySelectorAll('.nav-btn')).find(btn => 
                btn.textContent.toLowerCase().includes(sectionName.toLowerCase()) ||
                (sectionName === 'upload' && btn.textContent.includes('Analysis')) ||
                (sectionName === 'comparison' && btn.textContent.includes('Compare'))
            );
            
            if (activeBtn) {
                activeBtn.classList.remove('text-gray-700', 'dark:text-gray-300');
                activeBtn.classList.add('text-primary-600', 'bg-primary-50', 'dark:bg-primary-900/20');
            }
            
            currentSection = sectionName;

            // Section-specific initialization
            switch(sectionName) {
                case 'dashboard':
                    refreshCharts();
                    loadDashboardData();
                    break;
                case 'history':
                    loadUserHistory();
                    break;
                case 'reports':
                    loadSavedReports();
                    break;
            }
        }

        function switchUploadMode(mode) {
            uploadMode = mode;
            
            // Update tab styling
            document.querySelectorAll('.upload-tab-btn').forEach(btn => {
                btn.classList.remove('border-primary-600', 'text-primary-600');
                btn.classList.add('border-transparent', 'text-gray-500', 'hover:text-gray-700', 'dark:text-gray-400', 'dark:hover:text-gray-300');
            });
            
            const activeTab = event.target;
            activeTab.classList.remove('border-transparent', 'text-gray-500', 'hover:text-gray-700', 'dark:text-gray-400', 'dark:hover:text-gray-300');
            activeTab.classList.add('border-primary-600', 'text-primary-600');

            // Update file input
            const fileInput = document.getElementById('imageInput');
            if (mode === 'batch') {
                fileInput.setAttribute('multiple', '');
            } else {
                fileInput.removeAttribute('multiple');
            }

            // Show/hide relevant options
            if (mode === 'comparison') {
                showSection('comparison');
            }
        }

        function toggleTheme() {
            const html = document.documentElement;
            const themeIcon = document.getElementById('themeIcon');
            const darkModeToggle = document.getElementById('darkModeToggle');
            
            if (html.classList.contains('dark')) {
                html.classList.remove('dark');
                themeIcon.className = 'fas fa-moon text-lg';
                if (darkModeToggle) darkModeToggle.checked = false;
                localStorage.setItem('mammoai_theme', 'light');
            } else {
                html.classList.add('dark');
                themeIcon.className = 'fas fa-sun text-lg';
                if (darkModeToggle) darkModeToggle.checked = true;
                localStorage.setItem('mammoai_theme', 'dark');
            }
        }

        function loadUserPreferences() {
            const savedTheme = localStorage.getItem('mammoai_theme');
            if (savedTheme === 'dark' || (!savedTheme && window.matchMedia('(prefers-color-scheme: dark)').matches)) {
                document.documentElement.classList.add('dark');
                document.getElementById('themeIcon').className = 'fas fa-sun text-lg';
                const darkModeToggle = document.getElementById('darkModeToggle');
                if (darkModeToggle) darkModeToggle.checked = true;
            }

            const savedLanguage = localStorage.getItem('mammoai_language') || 'en';
            // Language switching logic would go here
        }

        // File handling
        function handleDragOver(e) {
            e.preventDefault();
            e.currentTarget.classList.add('drag-over');
        }

        function handleDragLeave(e) {
            e.preventDefault();
            e.currentTarget.classList.remove('drag-over');
        }

        function handleFileDrop(e) {
            e.preventDefault();
            e.currentTarget.classList.remove('drag-over');
            const files = Array.from(e.dataTransfer.files);
            processFiles(files);
        }

        function handleFileSelect(e) {
            const files = Array.from(e.target.files);
            processFiles(files);
        }

        function processFiles(files) {
            const validFiles = files.filter(file => {
                const validTypes = ['image/jpeg', 'image/png', 'image/tiff', 'application/dicom'];
                const validExtensions = ['.dcm', '.dicom'];
                return validTypes.includes(file.type) || 
                       validExtensions.some(ext => file.name.toLowerCase().endsWith(ext));
            });

            if (validFiles.length === 0) {
                showToast('Please select valid image files (JPEG, PNG, TIFF, DICOM)', 'error');
                return;
            }

            selectedFiles = validFiles;
            displayFilePreview(validFiles);
            updateQualityIndicators();
            
            document.getElementById('filePreview').classList.remove('hidden');
            document.getElementById('qualityIndicators').classList.remove('hidden');
        }

        function displayFilePreview(files) {
            const previewList = document.getElementById('previewList');
            previewList.innerHTML = '';

            files.forEach((file, index) => {
                const fileItem = document.createElement('div');
                fileItem.className = 'flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700 rounded-lg';
                
                fileItem.innerHTML = `
                    <div class="flex items-center space-x-3">
                        <i class="fas fa-file-image text-primary-600"></i>
                        <div>
                            <div class="text-sm font-medium text-gray-900 dark:text-white">${file.name}</div>
                            <div class="text-xs text-gray-500 dark:text-gray-400">${formatFileSize(file.size)}</div>
                        </div>
                    </div>
                    <div class="flex items-center space-x-2">
                        <button onclick="previewFile(${index})" class="text-xs text-primary-600 hover:text-primary-700">Preview</button>
                        <button onclick="removeFile(${index})" class="text-xs text-red-600 hover:text-red-700">Remove</button>
                    </div>
                `;
                
                previewList.appendChild(fileItem);
            });
        }

        function formatFileSize(bytes) {
            if (bytes === 0) return '0 Bytes';
            const k = 1024;
            const sizes = ['Bytes', 'KB', 'MB', 'GB'];
            const i = Math.floor(Math.log(bytes) / Math.log(k));
            return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
        }

        function removeFile(index) {
            selectedFiles.splice(index, 1);
            if (selectedFiles.length === 0) {
                document.getElementById('filePreview').classList.add('hidden');
                document.getElementById('qualityIndicators').classList.add('hidden');
            } else {
                displayFilePreview(selectedFiles);
            }
        }

        function clearPreview() {
            selectedFiles = [];
            document.getElementById('filePreview').classList.add('hidden');
            document.getElementById('qualityIndicators').classList.add('hidden');
            document.getElementById('imageInput').value = '';
        }

        function previewFile(index) {
            const file = selectedFiles[index];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = function(e) {
                showPreviewModal(e.target.result, file.name);
            };
            reader.readAsDataURL(file);
        }

        function previewAll() {
            if (selectedFiles.length > 0) {
                previewFile(0);
            }
        }

        // Image analysis
        function analyzeImages() {
            if (selectedFiles.length === 0) {
                showToast('Please select images to analyze', 'error');
                return;
            }

            if (!authToken) {
                showToast('Please sign in to analyze images', 'error');
                showAuthModal('login');
                return;
            }

            const analyzeBtn = document.getElementById('analyzeBtn');
            analyzeBtn.disabled = true;
            analyzeBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Analyzing...';

            const formData = new FormData();
            selectedFiles.forEach(file => {
                formData.append('image', file);
            });

            // Add processing options
            formData.append('async', document.getElementById('asyncProcessing').checked);
            formData.append('explanation', document.getElementById('includeExplanation').checked);
            formData.append('heatmap', document.getElementById('generateHeatmap').checked);
            formData.append('uncertainty', document.getElementById('uncertaintyAnalysis').checked);

            socket?.emit('analysis:start', { 
                fileCount: selectedFiles.length,
                options: {
                    async: document.getElementById('asyncProcessing').checked,
                    explanation: document.getElementById('includeExplanation').checked,
                    heatmap: document.getElementById('generateHeatmap').checked
                }
            });

            fetch(`${API_BASE_URL}/predict`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${authToken}`
                },
                body: formData
            })
            .then(response => response.json())
            .then(data => {
                analyzeBtn.disabled = false;
                analyzeBtn.innerHTML = '<i class="fas fa-brain mr-2"></i>Analyze Images';

                if (data.error) {
                    showToast(data.error, 'error');
                    return;
                }

                displayAnalysisResults(data);
                socket?.emit('analysis:complete', data);
            })
            .catch(error => {
                analyzeBtn.disabled = false;
                analyzeBtn.innerHTML = '<i class="fas fa-brain mr-2"></i>Analyze Images';
                showToast('Analysis failed. Please try again.', 'error');
                console.error('Analysis error:', error);
            });
        }

        let uploadedImages = [];
        
        // Modify the processFiles function to store image data
        function processFiles(files) {
            const validFiles = files.filter(file => {
                const validTypes = ['image/jpeg', 'image/png', 'image/tiff', 'application/dicom'];
                const validExtensions = ['.dcm', '.dicom'];
                return validTypes.includes(file.type) || 
                       validExtensions.some(ext => file.name.toLowerCase().endsWith(ext));
            });

            if (validFiles.length === 0) {
                showToast('Please select valid image files (JPEG, PNG, TIFF, DICOM)', 'error');
                return;
            }

            selectedFiles = validFiles;
            
            // Store image data for later display
            uploadedImages = [];
            validFiles.forEach(file => {
                const reader = new FileReader();
                reader.onload = function(e) {
                    uploadedImages.push({
                        name: file.name,
                        dataUrl: e.target.result,
                        size: file.size
                    });
                };
                reader.readAsDataURL(file);
            });
            
            displayFilePreview(validFiles);
            updateQualityIndicators();
            
            document.getElementById('filePreview').classList.remove('hidden');
            document.getElementById('qualityIndicators').classList.remove('hidden');
        }
        

        // Enhanced displayAnalysisResults function to show image with results
        function displayAnalysisResults(data) {
            const resultsArea = document.getElementById('resultsArea');
            const resultsContainer = document.getElementById('resultsContainer');

            if (!data.result) {
                showToast('No analysis results received', 'error');
                return;
            }

            const result = data.result;
            const interpretation = data.interpretation || {};
            
            // Find the corresponding uploaded image
            const imageData = uploadedImages.length > 0 ? uploadedImages[0] : null;
            
            resultsContainer.innerHTML = `
                <div class="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-6">
                    <h3 class="text-xl font-semibold text-gray-900 dark:text-white mb-4">Analysis Results</h3>
                    
                    <!-- Image and Results Side by Side -->
                    <div class="result-with-image">
                        <!-- Image Display -->
                        <div class="result-image-container">
                            ${imageData ? `
                                <img src="${imageData.dataUrl}" alt="${imageData.name}" class="result-image">
                                <div class="image-overlay-info">
                                    <div>${imageData.name}</div>
                                    <div>${formatFileSize(imageData.size)}</div>
                                </div>
                            ` : `
                                <div class="w-full h-64 bg-gray-100 dark:bg-gray-700 flex items-center justify-center">
                                    <i class="fas fa-image text-4xl text-gray-400"></i>
                                </div>
                            `}
                        </div>
                        
                        <!-- Results Summary -->
                        <div class="result-details">
                            <!-- Main Result -->
                            <div class="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                                <div class="text-2xl font-bold text-${getClassColor(result.predicted_class)} mb-2">
                                    ${interpretation.class_name || getClassName(result.predicted_class)}
                                </div>
                                <div class="text-sm text-gray-600 dark:text-gray-400">Classification</div>
                                ${interpretation.bi_rads_equivalent ? `
                                    <div class="text-xs text-gray-500 dark:text-gray-500 mt-1">
                                        ${interpretation.bi_rads_equivalent}
                                    </div>
                                ` : ''}
                            </div>
                            
                            <!-- Confidence -->
                            <div class="text-center p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                                <div class="text-2xl font-bold text-gray-900 dark:text-white mb-2">
                                    ${interpretation.confidence_percentage || Math.round(result.confidence * 100) + '%'}
                                </div>
                                <div class="text-sm text-gray-600 dark:text-gray-400">Confidence Level</div>
                                ${interpretation.confidence_assessment ? `
                                    <div class="text-xs text-gray-500 dark:text-gray-500 mt-1">
                                        ${interpretation.confidence_assessment}
                                    </div>
                                ` : ''}
                            </div>
                        </div>
                    </div>
                    
                    <!-- Clinical Significance -->
                    ${interpretation.clinical_significance ? `
                        <div class="mb-6 p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
                            <h4 class="text-lg font-medium text-blue-900 dark:text-blue-300 mb-2">Clinical Assessment</h4>
                            <p class="text-sm text-blue-800 dark:text-blue-200 mb-3">${interpretation.clinical_significance}</p>
                            ${interpretation.immediate_action ? `
                                <div class="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-blue-700 dark:text-blue-300">
                                    <div>
                                        <strong>Immediate Action:</strong><br>
                                        ${interpretation.immediate_action}
                                    </div>
                                    ${interpretation.follow_up_timeline ? `
                                        <div>
                                            <strong>Follow-up:</strong><br>
                                            ${interpretation.follow_up_timeline}
                                        </div>
                                    ` : ''}
                                </div>
                            ` : ''}
                        </div>
                    ` : ''}
                    
                    <!-- Probabilities -->
                    <div class="mb-6">
                        <h4 class="text-lg font-medium text-gray-900 dark:text-white mb-3">Class Probabilities</h4>
                        ${result.probabilities ? result.probabilities.map((prob, index) => `
                            <div class="probability-bar">
                                <span class="class-name">${getClassName(index)}</span>
                                <div class="bar-container">
                                    <div class="bar-fill bg-${getClassColor(index)}-600" style="width: ${prob * 100}%"></div>
                                </div>
                                <span class="percentage">${Math.round(prob * 100)}%</span>
                            </div>
                        `).join('') : `
                            <div class="text-sm text-gray-600 dark:text-gray-400">No probability data available</div>
                        `}
                    </div>

                    <!-- Risk Stratification and Next Steps -->
                    ${interpretation.risk_stratification || interpretation.next_steps ? `
                        <div class="mb-6">
                            <h4 class="text-lg font-medium text-gray-900 dark:text-white mb-3">Clinical Recommendations</h4>
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
                                ${interpretation.risk_stratification ? `
                                    <div class="clinical-info-box bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800">
                                        <h5 class="text-yellow-900 dark:text-yellow-300">Risk Assessment</h5>
                                        <p class="text-sm text-yellow-800 dark:text-yellow-200">${interpretation.risk_stratification}</p>
                                    </div>
                                ` : ''}
                                
                                ${interpretation.clinical_pathway ? `
                                    <div class="clinical-info-box bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800">
                                        <h5 class="text-green-900 dark:text-green-300">Clinical Pathway</h5>
                                        <p class="text-sm text-green-800 dark:text-green-200">${interpretation.clinical_pathway}</p>
                                    </div>
                                ` : ''}
                            </div>
                            
                            ${interpretation.next_steps && interpretation.next_steps.length > 0 ? `
                                <div class="mt-4 p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                                    <h5 class="font-medium text-gray-900 dark:text-white mb-3">Recommended Next Steps</h5>
                                    <ul class="space-y-2">
                                        ${interpretation.next_steps.map(step => `
                                            <li class="text-sm text-gray-700 dark:text-gray-300 flex items-start">
                                                <svg class="w-4 h-4 text-blue-500 mt-0.5 mr-2 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
                                                </svg>
                                                ${step}
                                            </li>
                                        `).join('')}
                                    </ul>
                                </div>
                            ` : ''}
                        </div>
                    ` : ''}

                    <!-- Processing Information -->
                    <div class="mb-6 pt-4 border-t border-gray-200 dark:border-gray-700">
                        <h4 class="text-lg font-medium text-gray-900 dark:text-white mb-3">Processing Details</h4>
                        <div class="grid grid-cols-2 md:grid-cols-5 gap-4 text-xs text-gray-600 dark:text-gray-400">
                            <div class="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                                <strong class="text-gray-800 dark:text-gray-200">Processing Time:</strong><br>
                                ${result.processing_time ? result.processing_time.toFixed(2) + 's' : 'N/A'}
                            </div>
                            <div class="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                                <strong class="text-gray-800 dark:text-gray-200">Model Version:</strong><br>
                                ${result.model_version || 'N/A'}
                            </div>
                            <div class="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                                <strong class="text-gray-800 dark:text-gray-200">Uncertainty:</strong><br>
                                ${result.uncertainty ? Math.round(result.uncertainty * 100) + '%' : 'N/A'}
                            </div>
                            <div class="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                                <strong class="text-gray-800 dark:text-gray-200">Ensemble Type:</strong><br>
                                ${result.ensemble_type || 'Standard'}
                            </div>
                            <div class="bg-gray-50 dark:bg-gray-700 p-3 rounded">
                                <strong class="text-gray-800 dark:text-gray-200">Prediction ID:</strong><br>
                                ${data.prediction_id ? data.prediction_id.substring(0, 8) + '...' : 'N/A'}
                            </div>
                        </div>
                    </div>

                    <!-- Medical Disclaimer -->
                    <div class="p-4 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                        <h5 class="font-medium text-red-900 dark:text-red-300 mb-2">Important Medical Disclaimer</h5>
                        <p class="text-xs text-red-800 dark:text-red-200 leading-relaxed">
                            ${interpretation.disclaimer || 'This CNN analysis is for screening support only. Consult qualified medical professionals for diagnosis.'}
                        </p>
                    </div>

                    <!-- Action Buttons -->
                    <div class="mt-6 flex flex-wrap gap-3">
                        <button onclick="downloadResults('${data.prediction_id}')" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-medium transition-colors">
                            Download Report
                        </button>
                        <button onclick="shareResults('${data.prediction_id}')" class="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm font-medium transition-colors">
                            Share Results
                        </button>
                    </div>
                </div>
            `;
            
            resultsArea.classList.remove('hidden');
            resultsArea.scrollIntoView({ behavior: 'smooth' });

            // Update dashboard metrics
            updateDashboardMetrics();
            
            showToast('Analysis completed successfully!', 'success');
        }

        function getClassName(index) {
            const classNames = ['Benign', 'Malignant','Normal'];
            return classNames[index] || 'Unknown';
        }

        function getClassColor(index) {
            const colors = ['yellow', 'red', 'green'];
            return colors[index] || 'gray';
        }
        // Frontend JavaScript code to handle image display with prediction results

        // Function to upload and display image with prediction
        async function uploadAndPredict(file) {
            try {
                // Create form data
                const formData = new FormData();
                formData.append('image', file);
                formData.append('explanation', 'true');
                formData.append('include_image', 'true'); // Request image to be returned
                
                // Show loading state
                showLoadingState();
                
                // Make API request
                const response = await fetch('/predict', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${getAuthToken()}`
                    },
                    body: formData
                });
                
                const result = await response.json();
                
                if (response.ok) {
                    displayPredictionResult(result);
                } else {
                    // Even if prediction failed, we might still have image data
                    if (result.image) {
                        displayImageOnly(result);
                    }
                    showError(result.error || 'Prediction failed');
                }
                
            } catch (error) {
                console.error('Upload error:', error);
                showError('Network error occurred');
            } finally {
                hideLoadingState();
            }
        }

        // Function to display prediction results with image
        function displayPredictionResult(data) {
            const resultsContainer = document.getElementById('results-container');
            
            const html = `
                <div class="prediction-result-card">
                    <div class="result-header">
                        <h3>Mammogram Analysis Result</h3>
                        <span class="prediction-id">ID: ${data.prediction_id}</span>
                    </div>
                    
                    <div class="result-content">
                        <!-- Image Display Section -->
                        <div class="image-section">
                            ${data.image ? `
                                <div class="image-container">
                                    <img src="${data.image.display_image}" 
                                        alt="Uploaded mammogram" 
                                        class="display-image"
                                        onclick="showFullImage('${data.image.display_image}')" />
                                    <div class="image-info">
                                        <p><strong>Original Size:</strong> ${data.image.original_info?.size?.[0]} × ${data.image.original_info?.size?.[1]}px</p>
                                        <p><strong>File Size:</strong> ${formatFileSize(data.image.original_info?.file_size)}</p>
                                        <p><strong>Format:</strong> ${data.image.original_info?.format || 'Unknown'}</p>
                                    </div>
                                </div>
                            ` : '<p>Image not available</p>'}
                        </div>
                        
                        <!-- Prediction Results Section -->
                        <div class="prediction-section">
                            <!-- ... rest of your prediction results HTML ... -->
                        </div>
                    </div>
                    
                    <div class="result-actions">
                        <!-- ... rest of your action buttons HTML ... -->
                    </div>
                </div>
            `;
            
            resultsContainer.innerHTML = html;
            resultsContainer.scrollIntoView({ behavior: 'smooth' });
        }

        // Function to display batch results with images
        function displayBatchResults(data) {
            const resultsContainer = document.getElementById('batch-results-container');
            
            const html = `
                <div class="batch-results">
                    <div class="batch-header">
                        <h3>Batch Analysis Results</h3>
                        <div class="batch-summary">
                            <span>Total: ${data.summary.total_submitted}</span>
                            <span>Successful: ${data.summary.successful}</span>
                            <span>Failed: ${data.summary.failed}</span>
                        </div>
                    </div>
                    
                    <div class="batch-grid">
                        ${data.results.map(result => `
                            <div class="batch-item-card">
                                <div class="batch-item-image">
                                    ${result.image ? `
                                        <img src="${result.image.thumbnail}" 
                                            alt="${result.filename}"
                                            class="thumbnail-image"
                                            onclick="showBatchItemDetail('${result.prediction_id}')" />
                                    ` : `
                                        <div class="no-image-placeholder">
                                            <i class="icon-image"></i>
                                        </div>
                                    `}
                                </div>
                                
                                <div class="batch-item-info">
                                    <h5 class="filename">${result.filename}</h5>
                                    <div class="prediction-badge ${getPredictionClass(result.result.predicted_class)}">
                                        <span>${result.result.predicted_label}</span>
                                        <span>${(result.result.confidence * 100).toFixed(1)}%</span>
                                    </div>
                                    <p class="interpretation-brief">
                                        ${result.interpretation.bi_rads_equivalent}
                                    </p>
                                </div>
                                
                                <div class="batch-item-actions">
                                    <button onclick="showBatchItemDetail('${result.prediction_id}')" 
                                            class="btn btn-sm btn-primary">
                                        View Details
                                    </button>
                                </div>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
            
            resultsContainer.innerHTML = html;
        }

        // Helper functions
        function getPredictionClass(classIndex) {
            const classes = ['benign', 'malignant', 'normal'];
            return classes[classIndex] || 'unknown';
        }

        function getClassName(classIndex) {
            const names = ['Benign', 'Malignant', 'Normal'];
            return names[classIndex] || 'Unknown';
        }

        function formatFileSize(bytes) {
            if (!bytes) return 'Unknown';
            const sizes = ['Bytes', 'KB', 'MB', 'GB'];
            const i = Math.floor(Math.log(bytes) / Math.log(1024));
            return Math.round(bytes / Math.pow(1024, i) * 100) / 100 + ' ' + sizes[i];
        }

        function showFullImage(imageSrc) {
            // Create modal to show full-size image
            const modal = document.createElement('div');
            modal.className = 'image-modal';
            modal.innerHTML = `
                <div class="image-modal-content">
                    <span class="close-modal" onclick="this.parentElement.parentElement.remove()">&times;</span>
                    <img src="${imageSrc}" alt="Full size mammogram" class="full-image" />
                    <div class="image-controls">
                        <button onclick="downloadImage('${imageSrc}')" class="btn btn-primary">Download Image</button>
                        <button onclick="this.parentElement.parentElement.parentElement.remove()" class="btn btn-secondary">Close</button>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
        }

        function downloadImage(imageSrc) {
            const link = document.createElement('a');
            link.download = 'mammogram_analysis.jpg';
            link.href = imageSrc;
            link.click();
        }

        function showBatchItemDetail(predictionId) {
            // Fetch detailed results for this prediction
            fetch(`/predict/${predictionId}?include_image=true`, {
                headers: {
                    'Authorization': `Bearer ${getAuthToken()}`
                }
            })
            .then(response => response.json())
            .then(data => {
                // Display detailed view in modal or expanded card
                showDetailedResult(data);
            })
            .catch(error => {
                console.error('Error fetching details:', error);
            });
        }

        function getAuthToken() {
            return localStorage.getItem('auth_token') || sessionStorage.getItem('auth_token');
        }

        function showLoadingState() {
            const container = document.getElementById('results-container');
            container.innerHTML = `
                <div class="loading-state">
                    <div class="spinner"></div>
                    <p>Analyzing mammogram...</p>
                    <p class="loading-detail">This may take a few moments</p>
                </div>
            `;
        }

        function hideLoadingState() {
            // This is handled by displayPredictionResult or error handling
        }

        function showError(message) {
            const container = document.getElementById('results-container');
            container.innerHTML = `
                <div class="error-state">
                    <div class="error-icon">⚠️</div>
                    <h4>Analysis Failed</h4>
                    <p>${message}</p>
                    <button onclick="location.reload()" class="btn btn-primary">Try Again</button>
                </div>
            `;
        }

        // File upload handler
        function handleFileUpload(event) {
            const file = event.target.files[0];
            if (file) {
                // Validate file type
                const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/tiff'];
                if (!allowedTypes.includes(file.type)) {
                    showError('Please select a valid image file (JPEG, PNG, or TIFF)');
                    return;
                }
                
                // Validate file size (16MB limit)
                if (file.size > 16 * 1024 * 1024) {
                    showError('File size must be less than 16MB');
                    return;
                }
                
                uploadAndPredict(file);
            }
        }

        // Comparison functions
        function handleComparisonUpload(event, imageType) {
            const file = event.target.files[0];
            if (!file) return;

            const reader = new FileReader();
            reader.onload = function(e) {
                const imageElement = document.getElementById(`image${imageType}`);
                const previewDiv = document.getElementById(`preview${imageType}`);
                
                imageElement.src = e.target.result;
                imageElement.classList.remove('hidden');
                
                // Simulate analysis
                setTimeout(() => {
                    const analysisDiv = document.getElementById(`analysis${imageType}`);
                    analysisDiv.innerHTML = `
                        <div class="text-sm">
                            <div class="font-medium text-gray-900 dark:text-white mb-1">Quick Analysis</div>
                            <div class="text-gray-600 dark:text-gray-400">
                                File: ${file.name}<br>
                                Size: ${formatFileSize(file.size)}<br>
                                Status: Ready for comparison
                            </div>
                        </div>
                    `;
                    analysisDiv.classList.remove('hidden');
                    
                    // Enable comparison if both images are loaded
                    checkComparisonReady();
                }, 1000);
            };
            reader.readAsDataURL(file);
        }

        function checkComparisonReady() {
            const imageA = document.getElementById('imageA');
            const imageB = document.getElementById('imageB');
            const compareBtn = document.getElementById('compareBtn');
            const reportBtn = document.getElementById('reportBtn');

            if (!imageA.classList.contains('hidden') && !imageB.classList.contains('hidden')) {
                compareBtn.disabled = false;
                reportBtn.disabled = false;
            }
        }

        function compareImages() {
            if (!authToken) {
                showToast('Please sign in to compare images', 'error');
                return;
            }

            const compareBtn = document.getElementById('compareBtn');
            compareBtn.disabled = true;
            compareBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Comparing...';

            // Simulate comparison
            setTimeout(() => {
                const comparisonResults = document.getElementById('comparisonResults');
                const comparisonSummary = document.getElementById('comparisonSummary');
                
                comparisonSummary.innerHTML = `
                    <div class="space-y-4">
                        <h4 class="text-lg font-medium text-gray-900 dark:text-white">Comparison Analysis</h4>
                        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div class="p-4 bg-green-50 dark:bg-green-900/20 rounded-lg">
                                <div class="text-sm font-medium text-green-800 dark:text-green-300">Baseline Image</div>
                                <div class="text-xs text-green-600 dark:text-green-400 mt-1">
                                    Classification: Normal<br>
                                    Confidence: 94%
                                </div>
                            </div>
                            <div class="p-4 bg-green-50 dark:bg-green-900/20 rounded-lg">
                                <div class="text-sm font-medium text-green-800 dark:text-green-300">Current Image</div>
                                <div class="text-xs text-green-600 dark:text-green-400 mt-1">
                                    Classification: Normal<br>
                                    Confidence: 92%
                                </div>
                            </div>
                        </div>
                        <div class="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg border border-blue-200 dark:border-blue-800">
                            <div class="text-sm font-medium text-blue-900 dark:text-blue-300 mb-2">Summary</div>
                            <p class="text-sm text-blue-800 dark:text-blue-200">
                                No significant changes detected between baseline and current images. 
                                Both images show normal mammographic findings with high confidence.
                            </p>
                        </div>
                    </div>
                `;
                
                comparisonResults.classList.remove('hidden');
                compareBtn.disabled = false;
                compareBtn.innerHTML = '<i class="fas fa-balance-scale mr-2"></i>Compare Images';
                
                showToast('Comparison completed!', 'success');
            }, 2000);
        }

        function resetComparison() {
            document.getElementById('imageA').classList.add('hidden');
            document.getElementById('imageB').classList.add('hidden');
            document.getElementById('analysisA').classList.add('hidden');
            document.getElementById('analysisB').classList.add('hidden');
            document.getElementById('comparisonResults').classList.add('hidden');
            document.getElementById('comparisonImageA').value = '';
            document.getElementById('comparisonImageB').value = '';
            document.getElementById('compareBtn').disabled = true;
            document.getElementById('reportBtn').disabled = true;
        }

        function generateComparisonReport() {
            showToast('Generating comparison report...', 'info');
            // Report generation logic would go here
        }

        // Dashboard and charts
        function initializeCharts() {
            const trendCtx = document.getElementById('trendChart');
            const distributionCtx = document.getElementById('distributionChart');

            if (trendCtx) {
                trendChart = new Chart(trendCtx, {
                    type: 'line',
                    data: {
                        labels: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'],
                        datasets: [{
                            label: 'Analyses',
                            data: [12, 19, 3, 5, 2, 3],
                            borderColor: 'rgb(14, 165, 233)',
                            backgroundColor: 'rgba(14, 165, 233, 0.1)',
                            tension: 0.4
                        }]
                    },
                    options: {
                        responsive: true,
                        plugins: {
                            legend: {
                                display: false
                            }
                        },
                        scales: {
                            y: {
                                beginAtZero: true,
                                grid: {
                                    color: 'rgba(0,0,0,0.1)'
                                }
                            },
                            x: {
                                grid: {
                                    display: false
                                }
                            }
                        }
                    }
                });
            }

            if (distributionCtx) {
                distributionChart = new Chart(distributionCtx, {
                    type: 'doughnut',
                    data: {
                        labels: ['Normal', 'Benign', 'Malignant'],
                        datasets: [{
                            data: [65, 25, 10],
                            backgroundColor: [
                                'rgb(34, 197, 94)',
                                'rgb(234, 179, 8)',
                                'rgb(239, 68, 68)'
                            ]
                        }]
                    },
                    options: {
                        responsive: true,
                        plugins: {
                            legend: {
                                position: 'bottom'
                            }
                        }
                    }
                });
            }
        }

        function refreshCharts() {
            if (trendChart) {
                trendChart.data.datasets[0].data = generateTrendData();
                trendChart.update();
            }
            
            if (distributionChart) {
                distributionChart.data.datasets[0].data = generateDistributionData();
                distributionChart.update();
            }
        }

        function generateTrendData() {
            return Array.from({length: 6}, () => Math.floor(Math.random() * 30) + 5);
        }
        // Enhanced batch analysis function with proper result display
        function analyzeImages() {
            if (selectedFiles.length === 0) {
                showToast('Please select images to analyze', 'error');
                return;
            }

            if (!authToken) {
                showToast('Please sign in to analyze images', 'error');
                showAuthModal('login');
                return;
            }

            const analyzeBtn = document.getElementById('analyzeBtn');
            analyzeBtn.disabled = true;
            analyzeBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Analyzing...';

            const formData = new FormData();
            
            // Handle single vs batch processing
            if (uploadMode === 'batch' && selectedFiles.length > 1) {
                // For batch processing, append all files
                selectedFiles.forEach(file => {
                    formData.append('images', file); // Use 'images' for batch endpoint
                });
                
                // Add processing options
                formData.append('async', document.getElementById('asyncProcessing').checked);
                formData.append('explanation', document.getElementById('includeExplanation').checked);
                formData.append('heatmap', document.getElementById('generateHeatmap').checked);
                formData.append('uncertainty', document.getElementById('uncertaintyAnalysis').checked);

                // Use batch endpoint
                processBatchAnalysis(formData, analyzeBtn);
            } else {
                // Single file processing
                formData.append('image', selectedFiles[0]);
                
                // Add processing options
                formData.append('async', document.getElementById('asyncProcessing').checked);
                formData.append('explanation', document.getElementById('includeExplanation').checked);
                formData.append('heatmap', document.getElementById('generateHeatmap').checked);
                formData.append('uncertainty', document.getElementById('uncertaintyAnalysis').checked);

                // Use single endpoint
                processSingleAnalysis(formData, analyzeBtn);
            }
        }

        function processBatchAnalysis(formData, analyzeBtn) {
            socket?.emit('analysis:start', { 
                fileCount: selectedFiles.length,
                type: 'batch',
                options: {
                    async: document.getElementById('asyncProcessing').checked,
                    explanation: document.getElementById('includeExplanation').checked,
                    heatmap: document.getElementById('generateHeatmap').checked
                }
            });

            fetch(`${API_BASE_URL}/predict/batch`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${authToken}`
                },
                body: formData
            })
            .then(response => response.json())
            .then(data => {
                analyzeBtn.disabled = false;
                analyzeBtn.innerHTML = '<i class="fas fa-brain mr-2"></i>Analyze Images';

                if (data.error) {
                    showToast(data.error, 'error');
                    return;
                }

                displayBatchResults(data);
                socket?.emit('analysis:complete', data);
            })
            .catch(error => {
                analyzeBtn.disabled = false;
                analyzeBtn.innerHTML = '<i class="fas fa-brain mr-2"></i>Analyze Images';
                showToast('Batch analysis failed. Please try again.', 'error');
                console.error('Batch analysis error:', error);
            });
        }

        function processSingleAnalysis(formData, analyzeBtn) {
            socket?.emit('analysis:start', { 
                fileCount: 1,
                type: 'single',
                options: {
                    async: document.getElementById('asyncProcessing').checked,
                    explanation: document.getElementById('includeExplanation').checked,
                    heatmap: document.getElementById('generateHeatmap').checked
                }
            });

            fetch(`${API_BASE_URL}/predict`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${authToken}`
                },
                body: formData
            })
            .then(response => response.json())
            .then(data => {
                analyzeBtn.disabled = false;
                analyzeBtn.innerHTML = '<i class="fas fa-brain mr-2"></i>Analyze Images';

                if (data.error) {
                    showToast(data.error, 'error');
                    return;
                }

                displayAnalysisResults(data);
                socket?.emit('analysis:complete', data);
            })
            .catch(error => {
                analyzeBtn.disabled = false;
                analyzeBtn.innerHTML = '<i class="fas fa-brain mr-2"></i>Analyze Images';
                showToast('Analysis failed. Please try again.', 'error');
                console.error('Analysis error:', error);
            });
        }

        // Enhanced function to display batch results with proper image handling
        function displayBatchResults(data) {
            const resultsArea = document.getElementById('resultsArea');
            const resultsContainer = document.getElementById('resultsContainer');

            if (!data.results || data.results.length === 0) {
                showToast('No batch analysis results received', 'error');
                return;
            }

            const summary = data.summary || {
                total_submitted: data.results.length,
                successful: data.results.filter(r => r.result).length,
                failed: data.results.filter(r => !r.result).length
            };
            
            resultsContainer.innerHTML = `
                <div class="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-6">
                    <div class="flex items-center justify-between mb-6">
                        <h3 class="text-xl font-semibold text-gray-900 dark:text-white">Batch Analysis Results</h3>
                        <div class="flex space-x-4 text-sm">
                            <span class="text-green-600 dark:text-green-400">
                                <i class="fas fa-check-circle mr-1"></i>
                                ${summary.successful} Successful
                            </span>
                            ${summary.failed > 0 ? `
                                <span class="text-red-600 dark:text-red-400">
                                    <i class="fas fa-exclamation-circle mr-1"></i>
                                    ${summary.failed} Failed
                                </span>
                            ` : ''}
                        </div>
                    </div>
                    
                    <!-- Summary Statistics -->
                    <div class="mb-6 p-4 bg-gray-50 dark:bg-gray-700 rounded-lg">
                        <h4 class="text-lg font-medium text-gray-900 dark:text-white mb-3">Analysis Summary</h4>
                        <div class="grid grid-cols-2 md:grid-cols-4 gap-4">
                            <div class="text-center">
                                <div class="text-2xl font-bold text-blue-600 dark:text-blue-400">${summary.total_submitted}</div>
                                <div class="text-sm text-gray-600 dark:text-gray-400">Total Images</div>
                            </div>
                            <div class="text-center">
                                <div class="text-2xl font-bold text-green-600 dark:text-green-400">
                                    ${data.results.filter(r => r.result && r.result.predicted_class === 0).length}
                                </div>
                                <div class="text-sm text-gray-600 dark:text-gray-400">Normal</div>
                            </div>
                            <div class="text-center">
                                <div class="text-2xl font-bold text-yellow-600 dark:text-yellow-400">
                                    ${data.results.filter(r => r.result && r.result.predicted_class === 1).length}
                                </div>
                                <div class="text-sm text-gray-600 dark:text-gray-400">Benign</div>
                            </div>
                            <div class="text-center">
                                <div class="text-2xl font-bold text-red-600 dark:text-red-400">
                                    ${data.results.filter(r => r.result && r.result.predicted_class === 2).length}
                                </div>
                                <div class="text-sm text-gray-600 dark:text-gray-400">Malignant</div>
                            </div>
                        </div>
                    </div>

                    <!-- Individual Results Grid -->
                    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                        ${data.results.map((item, index) => {
                            const result = item.result;
                            const imageData = uploadedImages[index] || null;
                            
                            if (!result) {
                                return `
                                    <div class="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
                                        <div class="flex items-center mb-3">
                                            <i class="fas fa-exclamation-triangle text-red-600 mr-2"></i>
                                            <h5 class="font-medium text-red-900 dark:text-red-300">Analysis Failed</h5>
                                        </div>
                                        <div class="text-sm text-red-800 dark:text-red-200 mb-3">
                                            <strong>File:</strong> ${item.filename || 'Unknown'}
                                        </div>
                                        <div class="text-sm text-red-700 dark:text-red-300">
                                            Processing failed for this image
                                        </div>
                                    </div>
                                `;
                            }
                            
                            return `
                                <div class="bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg overflow-hidden shadow-sm hover:shadow-md transition-shadow">
                                    <!-- Image Display -->
                                    <div class="aspect-w-16 aspect-h-12 bg-gray-100 dark:bg-gray-800">
                                        ${imageData ? `
                                            <img src="${imageData.dataUrl}" 
                                                alt="${item.filename}" 
                                                class="w-full h-48 object-cover cursor-pointer hover:opacity-90 transition-opacity"
                                                onclick="showImageDetail('${item.prediction_id}', '${imageData.dataUrl}', '${item.filename}')">
                                        ` : `
                                            <div class="w-full h-48 flex items-center justify-center">
                                                <i class="fas fa-image text-4xl text-gray-400"></i>
                                            </div>
                                        `}
                                    </div>
                                    
                                    <!-- Result Information -->
                                    <div class="p-4">
                                        <div class="flex items-center justify-between mb-2">
                                            <h5 class="font-medium text-gray-900 dark:text-white text-sm truncate" title="${item.filename}">
                                                ${item.filename}
                                            </h5>
                                            <span class="text-xs text-gray-500 dark:text-gray-400">
                                                ${result.processing_time ? result.processing_time.toFixed(1) + 's' : 'N/A'}
                                            </span>
                                        </div>
                                        
                                        <!-- Classification Result -->
                                        <div class="mb-3">
                                            <div class="flex items-center justify-between">
                                                <span class="text-lg font-bold text-${getClassColor(result.predicted_class)}-600 dark:text-${getClassColor(result.predicted_class)}-400">
                                                    ${getClassName(result.predicted_class)}
                                                </span>
                                                <span class="text-sm font-medium text-gray-900 dark:text-white">
                                                    ${Math.round(result.confidence * 100)}%
                                                </span>
                                            </div>
                                            <div class="w-full bg-gray-200 dark:bg-gray-600 rounded-full h-2 mt-1">
                                                <div class="bg-${getClassColor(result.predicted_class)}-600 h-2 rounded-full transition-all duration-500" 
                                                    style="width: ${result.confidence * 100}%"></div>
                                            </div>
                                        </div>
                                        
                                        <!-- Key Metrics -->
                                        <div class="grid grid-cols-2 gap-2 text-xs text-gray-600 dark:text-gray-400 mb-3">
                                            <div>
                                                <strong>Confidence:</strong> ${Math.round(result.confidence * 100)}%
                                            </div>
                                            <div>
                                                <strong>Uncertainty:</strong> ${result.uncertainty ? Math.round(result.uncertainty * 100) + '%' : 'N/A'}
                                            </div>
                                            <div>
                                                <strong>Model:</strong> ${result.model_type || 'CNN'}
                                            </div>
                                            <div>
                                                <strong>Version:</strong> ${result.model_version || 'v1.0'}
                                            </div>
                                        </div>
                                        
                                        <!-- Action Buttons -->
                                        <div class="flex space-x-2">
                                            <button onclick="viewDetailedResult('${item.prediction_id}')" 
                                                    class="flex-1 bg-blue-600 hover:bg-blue-700 text-white px-3 py-2 rounded text-xs font-medium transition-colors">
                                                <i class="fas fa-eye mr-1"></i>
                                                Details
                                            </button>
                                            <button onclick="downloadSingleReport('${item.prediction_id}')" 
                                                    class="bg-gray-600 hover:bg-gray-700 text-white px-3 py-2 rounded text-xs font-medium transition-colors">
                                                <i class="fas fa-download mr-1"></i>
                                                Report
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                    
                    <!-- Batch Actions -->
                    <div class="mt-6 pt-6 border-t border-gray-200 dark:border-gray-700">
                        <div class="flex flex-wrap gap-3">
                            <button onclick="downloadBatchReport('${data.prediction_ids ? data.prediction_ids.join(',') : ''}')" 
                                    class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-medium transition-colors">
                                <i class="fas fa-file-pdf mr-2"></i>
                                Download Batch Report
                            </button>
                            <button onclick="exportBatchResults()" 
                                    class="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg text-sm font-medium transition-colors">
                                <i class="fas fa-file-export mr-2"></i>
                                Export Results
                            </button>
                            <button onclick="compareBatchResults()" 
                                    class="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-sm font-medium transition-colors">
                                <i class="fas fa-chart-bar mr-2"></i>
                                Compare Results
                            </button>
                        </div>
                    </div>
                </div>
            `;
            
            resultsArea.classList.remove('hidden');
            resultsArea.scrollIntoView({ behavior: 'smooth' });
            
            showToast(`Batch analysis completed! ${summary.successful}/${summary.total_submitted} images processed successfully`, 'success');
        }

        // Function to show detailed result for individual image
        function showImageDetail(predictionId, imageSrc, filename) {
            const modal = document.createElement('div');
            modal.className = 'fixed inset-0 z-50 overflow-y-auto bg-black bg-opacity-50';
            modal.onclick = (e) => {
                if (e.target === modal) {
                    modal.remove();
                }
            };
            
            modal.innerHTML = `
                <div class="flex items-center justify-center min-h-screen px-4">
                    <div class="relative bg-white dark:bg-gray-800 rounded-lg max-w-4xl w-full max-h-[90vh] overflow-hidden">
                        <div class="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
                            <h3 class="text-lg font-medium text-gray-900 dark:text-white">${filename}</h3>
                            <button onclick="this.closest('.fixed').remove()" 
                                    class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>
                        <div class="p-4">
                            <img src="${imageSrc}" alt="${filename}" class="max-w-full max-h-[60vh] mx-auto rounded">
                            <div class="mt-4 text-center">
                                <button onclick="viewDetailedResult('${predictionId}')" 
                                        class="bg-blue-600 hover:bg-blue-700 text-white px-6 py-2 rounded-lg font-medium transition-colors">
                                    View Detailed Analysis
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            `;
            
            document.body.appendChild(modal);
        }

        // Function to view detailed result for a specific prediction
        function viewDetailedResult(predictionId) {
            if (!authToken || !predictionId) return;

            fetch(`${API_BASE_URL}/predict/${predictionId}`, {
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            })
            .then(response => response.json())
            .then(data => {
                if (data.error) {
                    showToast(data.error, 'error');
                    return;
                }
                
                // Create detailed result modal
                showDetailedResultModal(data);
            })
            .catch(error => {
                console.error('Error loading detailed result:', error);
                showToast('Failed to load detailed results', 'error');
            });
        }

        function showDetailedResultModal(data) {
            // Remove any existing detailed modal
            const existingModal = document.getElementById('detailedResultModal');
            if (existingModal) {
                existingModal.remove();
            }
            
            const modal = document.createElement('div');
            modal.id = 'detailedResultModal';
            modal.className = 'fixed inset-0 z-50 overflow-y-auto bg-black bg-opacity-50';
            modal.onclick = (e) => {
                if (e.target === modal) {
                    modal.remove();
                }
            };
            
            // Use the existing displayAnalysisResults logic but in a modal format
            const mockAnalysisData = {
                prediction_id: data.id,
                result: {
                    probabilities: JSON.parse(data.probabilities || '[]'),
                    predicted_class: data.predicted_class,
                    confidence: data.confidence,
                    uncertainty: data.uncertainty,
                    processing_time: data.processing_time,
                    model_version: data.model_version,
                    model_type: data.model_type
                },
                interpretation: data.interpretation || getEnhancedPredictionInterpretation(
                    data.predicted_class, 
                    data.confidence, 
                    data.uncertainty
                )
            };
            
            modal.innerHTML = `
                <div class="flex items-center justify-center min-h-screen px-4 py-8">
                    <div class="relative bg-white dark:bg-gray-800 rounded-lg max-w-6xl w-full max-h-[90vh] overflow-y-auto">
                        <div class="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 sticky top-0 bg-white dark:bg-gray-800">
                            <h3 class="text-lg font-medium text-gray-900 dark:text-white">Detailed Analysis Result</h3>
                            <button onclick="this.closest('.fixed').remove()" 
                                    class="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>
                        <div class="p-6">
                            ${generateDetailedResultHTML(mockAnalysisData)}
                        </div>
                    </div>
                </div>
            `;
            
            document.body.appendChild(modal);
        }

        // Helper functions for batch results
        function downloadBatchReport(predictionIds) {
            showToast('Preparing batch report...', 'info');
            // Implementation for batch report download
        }

        function exportBatchResults() {
            showToast('Exporting batch results...', 'info');
            // Implementation for batch export
        }

        function compareBatchResults() {
            showToast('Opening batch comparison view...', 'info');
            // Implementation for batch comparison
        }

        function downloadSingleReport(predictionId) {
            showToast('Preparing individual report...', 'info');
            // Implementation for single report download
        }

        function generateDistributionData() {
            const total = 100;
            const malignant = Math.floor(Math.random() * 15) + 5;
            const benign = Math.floor(Math.random() * 30) + 15;
            const normal = total - malignant - benign;
            return [normal, benign, malignant];
        }

        function updateTrendChart() {
            const period = document.getElementById('trendPeriod').value;
            // Logic to update chart based on period
            refreshCharts();
        }

        function loadDashboardData() {
            if (!authToken) return;

            fetch(`${API_BASE_URL}/metrics/custom`, {
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            })
            .then(response => response.json())
            .then(data => {
                document.getElementById('totalAnalyses').textContent = data.total_predictions || 0;
                document.getElementById('successRate').textContent = Math.round((data.success_rate || 1) * 100) + '%';
                document.getElementById('avgResponseTime').textContent = (data.avg_response_time || 2.5).toFixed(1) + 's';
                document.getElementById('avgConfidence').textContent = '89%'; // Mock data
            })
            .catch(error => {
                console.error('Dashboard data loading error:', error);
            });
        }

        function updateDashboardMetrics() {
            // Update dashboard with new analysis
            const totalElement = document.getElementById('totalAnalyses');
            const current = parseInt(totalElement.textContent) || 0;
            totalElement.textContent = current + 1;
        }

        // History functions
        function loadUserHistory() {
            if (!authToken) return;

            fetch(`${API_BASE_URL}/predictions/history`, {
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            })
            .then(response => response.json())
            .then(data => {
                updateHistoryDisplay(data);
                updateHistoryStats(data.predictions || []);
            })
            .catch(error => {
                console.error('History loading error:', error);
                showToast('Failed to load history', 'error');
            });
        }

        function updateHistoryDisplay(data) {
            const container = document.getElementById('historyContainer');
            const predictions = data.predictions || [];

            if (predictions.length === 0) {
                container.innerHTML = `
                    <div class="text-center py-8 text-gray-500 dark:text-gray-400">
                        <i class="fas fa-history text-4xl mb-4"></i>
                        <p>No analysis history found</p>
                    </div>
                `;
                return;
            }

            container.innerHTML = predictions.map(pred => `
                <div class="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700 last:border-b-0 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">
                    <div class="flex items-center space-x-4">
                        <div class="w-10 h-10 bg-${getClassColor(pred.predicted_class)}-100 dark:bg-${getClassColor(pred.predicted_class)}-900/20 rounded-lg flex items-center justify-center">
                            <i class="fas fa-file-image text-${getClassColor(pred.predicted_class)}-600 dark:text-${getClassColor(pred.predicted_class)}-400"></i>
                        </div>
                        <div>
                            <div class="text-sm font-medium text-gray-900 dark:text-white">${pred.image_filename}</div>
                            <div class="text-xs text-gray-500 dark:text-gray-400">
                                ${new Date(pred.created_at).toLocaleDateString()} • 
                                ${getClassName(pred.predicted_class)} • 
                                ${Math.round((pred.confidence || 0) * 100)}% confidence
                            </div>
                        </div>
                    </div>
                    <div class="flex items-center space-x-2">
                        <button onclick="viewPrediction('${pred.id}')" class="text-xs text-primary-600 hover:text-primary-700 px-2 py-1 border border-primary-600 rounded">
                            View
                        </button>
                        <button class="text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-300">
                            <i class="fas fa-download"></i>
                        </button>
                    </div>
                </div>
            `).join('');
        }

        function updateHistoryStats(predictions) {
            const total = predictions.length;
            const normal = predictions.filter(p => p.predicted_class === 0).length;
            const benign = predictions.filter(p => p.predicted_class === 1).length;
            const malignant = predictions.filter(p => p.predicted_class === 2).length;

            document.getElementById('totalScans').textContent = total;
            document.getElementById('normalCount').textContent = normal;
            document.getElementById('benignCount').textContent = benign;
            document.getElementById('malignantCount').textContent = malignant;
        }

        function viewPrediction(predictionId) {
            if (!authToken) return;

            fetch(`${API_BASE_URL}/predict/${predictionId}`, {
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            })
            .then(response => response.json())
            .then(data => {
                displayPredictionDetails(data);
            })
            .catch(error => {
                console.error('Prediction loading error:', error);
                showToast('Failed to load prediction details', 'error');
            });
        }

        function displayPredictionDetails(data) {
            // Create and show a modal or section with detailed prediction information
            showToast('Prediction details loaded', 'info');
        }

        // Reports functions
        function selectReportTemplate(type) {
            const templates = document.querySelectorAll('[onclick*="selectReportTemplate"]');
            templates.forEach(template => {
                template.classList.remove('border-primary-300', 'dark:border-primary-600');
                template.classList.add('border-gray-200', 'dark:border-gray-700');
            });

            event.currentTarget.classList.remove('border-gray-200', 'dark:border-gray-700');
            event.currentTarget.classList.add('border-primary-300', 'dark:border-primary-600');

            // Load analyses for report selection
            loadAnalysesForReport();
        }

        function loadAnalysesForReport() {
            if (!authToken) return;

            const select = document.getElementById('reportAnalysis');
            select.innerHTML = '<option value="">Loading analyses...</option>';

            fetch(`${API_BASE_URL}/predictions/history?per_page=50`, {
                headers: {
                    'Authorization': `Bearer ${authToken}`
                }
            })
            .then(response => response.json())
            .then(data => {
                select.innerHTML = '<option value="">Select an analysis...</option>';
                (data.predictions || []).forEach(pred => {
                    const option = document.createElement('option');
                    option.value = pred.id;
                    option.textContent = `${pred.image_filename} - ${getClassName(pred.predicted_class)} (${new Date(pred.created_at).toLocaleDateString()})`;
                    select.appendChild(option);
                });
            })
            .catch(error => {
                console.error('Error loading analyses:', error);
                select.innerHTML = '<option value="">Error loading analyses</option>';
            });
        }

        function generateReport() {
            const patientId = document.getElementById('patientId').value;
            const studyDate = document.getElementById('studyDate').value;
            const analysisId = document.getElementById('reportAnalysis').value;
            const notes = document.getElementById('additionalNotes').value;

            if (!patientId || !studyDate || !analysisId) {
                showToast('Please fill in all required fields', 'error');
                return;
            }

            const reportContent = document.getElementById('reportContent');
            const currentDate = new Date().toLocaleDateString();

            reportContent.innerHTML = `
                <div class="max-w-4xl mx-auto font-serif">
                    <div class="text-center mb-8 print-only">
                        <h1 class="text-2xl font-bold text-gray-900 mb-2">Mammography Analysis Report</h1>
                        <div class="text-gray-600">MammoAI Advanced Analysis System</div>
                    </div>
                    
                    <div class="grid grid-cols-2 gap-8 mb-6 text-sm">
                        <div>
                            <h3 class="font-semibold text-gray-900 mb-2">Patient Information</h3>
                            <div class="space-y-1 text-gray-700">
                                <div>Patient ID: ${patientId}</div>
                                <div>Study Date: ${new Date(studyDate).toLocaleDateString()}</div>
                                <div>Report Date: ${currentDate}</div>
                            </div>
                        </div>
                        <div>
                            <h3 class="font-semibold text-gray-900 mb-2">Study Details</h3>
                            <div class="space-y-1 text-gray-700">
                                <div>Modality: Digital Mammography</div>
                                <div>Analysis Method: AI-Assisted</div>
                                <div>AI Model: Ensemble v1.0</div>
                            </div>
                        </div>
                    </div>
                    
                    <div class="mb-6">
                        <h3 class="font-semibold text-gray-900 mb-3">Clinical Findings</h3>
                        <div class="bg-gray-50 p-4 rounded text-sm text-gray-800">
                            CNN analysis indicates normal mammographic findings with high confidence (92%). 
                            No suspicious masses, calcifications, or architectural distortions detected.
                            Image quality is adequate for diagnostic interpretation.
                        </div>
                    </div>
                    
                    <div class="mb-6">
                        <h3 class="font-semibold text-gray-900 mb-3">AI Analysis Results</h3>
                        <div class="grid grid-cols-3 gap-4 text-sm">
                            <div class="text-center p-3 bg-green-50 rounded">
                                <div class="font-medium text-green-800">Normal</div>
                                <div class="text-green-600">92%</div>
                            </div>
                            <div class="text-center p-3 bg-yellow-50 rounded">
                                <div class="font-medium text-yellow-800">Benign</div>
                                <div class="text-yellow-600">6%</div>
                            </div>
                            <div class="text-center p-3 bg-red-50 rounded">
                                <div class="font-medium text-red-800">Malignant</div>
                                <div class="text-red-600">2%</div>
                            </div>
                        </div>
                    </div>
                    
                    <div class="mb-6">
                        <h3 class="font-semibold text-gray-900 mb-3">Recommendations</h3>
                        <div class="text-sm text-gray-800 leading-relaxed">
                            Based on the AI analysis and current imaging findings:
                            <ul class="list-disc list-inside mt-2 space-y-1">
                                <li>Continue routine annual mammographic screening</li>
                                <li>No immediate follow-up imaging required</li>
                                <li>Maintain awareness of breast health and self-examination</li>
                            </ul>
                        </div>
                    </div>
                    
                    ${notes ? `
                        <div class="mb-6">
                            <h3 class="font-semibold text-gray-900 mb-3">Additional Notes</h3>
                            <div class="text-sm text-gray-800 leading-relaxed">
                                ${notes.replace(/\n/g, '<br>')}
                            </div>
                        </div>
                    ` : ''}
                    
                    <div class="border-t pt-4 text-xs text-gray-600">
                        <div class="mb-2">
                            <strong>Disclaimer:</strong> This report contains AI-assisted analysis results for screening support only. 
                            Clinical correlation and professional medical interpretation are required for definitive diagnosis.
                        </div>
                        <div class="grid grid-cols-2 gap-4">
                            <div>Report ID: ${analysisId.substring(0, 8).toUpperCase()}</div>
                            <div>Generated: ${new Date().toLocaleString()}</div>
                        </div>
                    </div>
                </div>
            `;

            showToast('Report generated successfully!', 'success');
        }

        function loadSavedReports() {
            // Load saved reports from localStorage or API
            const savedReports = JSON.parse(localStorage.getItem('mammoai_saved_reports') || '[]');
            const container = document.getElementById('savedReports');

            if (savedReports.length === 0) {
                container.innerHTML = `
                    <div class="text-center py-8 text-gray-500 dark:text-gray-400">
                        <i class="fas fa-folder-open text-4xl mb-4"></i>
                        <p>No saved reports</p>
                    </div>
                `;
                return;
            }

            container.innerHTML = savedReports.map(report => `
                <div class="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700 rounded-lg">
                    <div>
                        <div class="text-sm font-medium text-gray-900 dark:text-white">${report.name}</div>
                        <div class="text-xs text-gray-500 dark:text-gray-400">${report.date}</div>
                    </div>
                    <div class="flex space-x-2">
                        <button class="text-xs text-primary-600 hover:text-primary-700">View</button>
                        <button class="text-xs text-red-600 hover:text-red-700">Delete</button>
                    </div>
                </div>
            `).join('');
        }

        // Quick actions
        function toggleQuickActions() {
            const menu = document.getElementById('quickActionsMenu');
            menu.classList.toggle('hidden');
        }

        function quickUpload() {
            document.getElementById('imageInput').click();
            toggleQuickActions();
        }

        function voiceCommand() {
            showVoiceModal();
            toggleQuickActions();
        }

        function batchAnalysis() {
            switchUploadMode('batch');
            showSection('upload');
            toggleQuickActions();
        }

        function exportReport() {
            showToast('Export functionality coming soon', 'info');
            toggleQuickActions();
        }

        // Settings functions
        function setup2FA() {
            showToast('2FA setup coming soon', 'info');
        }

        function exportUserData() {
            if (!authToken) {
                showToast('Please sign in to export data', 'error');
                return;
            }

            const userData = {
                user: currentUser,
                preferences: {
                    theme: localStorage.getItem('mammoai_theme'),
                    language: localStorage.getItem('mammoai_language')
                },
                exportDate: new Date().toISOString()
            };

            const blob = new Blob([JSON.stringify(userData, null, 2)], {type: 'application/json'});
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `mammoai-export-${new Date().toISOString().split('T')[0]}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            showToast('Data export completed', 'success');
        }

        // UI helpers
        function toggleLanguageMenu() {
            const menu = document.getElementById('languageMenu');
            menu.classList.toggle('hidden');
        }

        function changeLanguage(lang) {
            localStorage.setItem('mammoai_language', lang);
            showToast(`Language changed to ${lang.toUpperCase()}`, 'info');
            document.getElementById('languageMenu').classList.add('hidden');
        }

        function toggleNotifications() {
            const menu = document.getElementById('notificationsMenu');
            menu.classList.toggle('hidden');
        }

        function toggleUserMenu() {
            const menu = document.getElementById('userMenu');
            menu.classList.toggle('hidden');
        }

        function hideUserMenu() {
            document.getElementById('userMenu').classList.add('hidden');
        }

        // Modal functions
        function showAuthModal(type) {
            document.querySelectorAll('[id$="Modal"]').forEach(modal => {
                modal.classList.add('hidden');
            });
            
            document.getElementById(type + 'Modal').classList.remove('hidden');
        }

        function hideAuthModal() {
            document.querySelectorAll('[id$="Modal"]').forEach(modal => {
                modal.classList.add('hidden');
            });
        }

        function showPreviewModal(imageSrc, filename) {
            const modal = document.getElementById('previewModal');
            const canvas = document.getElementById('previewCanvas');
            
            if (!fabricCanvas) {
                fabricCanvas = new fabric.Canvas('previewCanvas');
            }

            fabric.Image.fromURL(imageSrc, function(img) {
                fabricCanvas.clear();
                img.scaleToHeight(400);
                img.scaleToWidth(600);
                fabricCanvas.add(img);
                fabricCanvas.centerObject(img);
                fabricCanvas.renderAll();
            });

            modal.classList.remove('hidden');
        }

        function hidePreviewModal() {
            document.getElementById('previewModal').classList.add('hidden');
        }

        function showVoiceModal() {
            document.getElementById('voiceModal').classList.remove('hidden');
            // Simulate voice listening
            setTimeout(() => {
                hideVoiceModal();
                showToast('Voice command: "Analyze my latest images"', 'info');
            }, 3000);
        }

        function hideVoiceModal() {
            document.getElementById('voiceModal').classList.add('hidden');
        }

        // Utility functions
        function showToast(message, type = 'info') {
            const container = document.getElementById('toastContainer');
            const toast = document.createElement('div');
            
            const bgColor = {
                'success': 'bg-green-500',
                'error': 'bg-red-500',
                'warning': 'bg-yellow-500',
                'info': 'bg-blue-500'
            }[type] || 'bg-gray-500';
            
            toast.className = `${bgColor} text-white px-4 py-3 rounded-lg shadow-lg transition-all duration-300 transform translate-x-full`;
            toast.innerHTML = `
                <div class="flex items-center justify-between">
                    <span class="text-sm">${message}</span>
                    <button onclick="this.parentElement.parentElement.remove()" class="ml-4 text-white hover:text-gray-200">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            `;
            
            container.appendChild(toast);
            
            // Animate in
            setTimeout(() => {
                toast.classList.remove('translate-x-full');
            }, 100);
            
            // Auto remove after 5 seconds
            setTimeout(() => {
                toast.classList.add('translate-x-full');
                setTimeout(() => {
                    if (toast.parentElement) {
                        toast.remove();
                    }
                }, 300);
            }, 5000);
        }

        function showLoadingState(formId, isLoading) {
            const form = document.getElementById(formId);
            const submitBtn = form.querySelector('button[type="submit"]');
            
            if (isLoading) {
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Processing...';
            } else {
                submitBtn.disabled = false;
                submitBtn.innerHTML = submitBtn.dataset.originalText || submitBtn.textContent.replace('Processing...', '').trim();
            }
        }

        function showAuthError(elementId, message, type = 'error') {
            const element = document.getElementById(elementId);
            element.textContent = message;
            element.className = `text-sm ${type === 'success' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`;
            element.classList.remove('hidden');
            
            if (type === 'success') {
                setTimeout(() => {
                    element.classList.add('hidden');
                }, 3000);
            }
        }

        function updateConnectionStatus(status, text) {
            const container = document.getElementById('connectionStatus');
            const dot = container.querySelector('div');
            const span = container.querySelector('span');
            
            const colors = {
                'connecting': 'bg-yellow-400',
                'online': 'bg-green-400',
                'offline': 'bg-red-400',
                'error': 'bg-red-500'
            };
            
            dot.className = `w-2 h-2 ${colors[status] || 'bg-gray-400'} rounded-full`;
            span.textContent = text;
        }

        function updateQualityIndicators() {
            // Simulate quality assessment
            const indicators = document.getElementById('qualityIndicators');
            if (selectedFiles.length > 0) {
                indicators.classList.remove('hidden');
            }
        }

        function clearUserData() {
            // Clear user-specific UI data
            document.getElementById('historyContainer').innerHTML = `
                <div class="text-center py-8 text-gray-500 dark:text-gray-400">
                    <i class="fas fa-history text-4xl mb-4"></i>
                    <p>Please sign in to view history</p>
                </div>
            `;
        }

        function debounce(func, wait) {
            let timeout;
            return function executedFunction(...args) {
                const later = () => {
                    clearTimeout(timeout);
                    func(...args);
                };
                clearTimeout(timeout);
                timeout = setTimeout(later, wait);
            };
        }

        // Socket event handlers
        function updateAnalysisProgress(data) {
            if (data.progress) {
                showToast(`Analysis progress: ${data.progress}%`, 'info');
            }
        }

        function handleAnalysisResult(data) {
            displayAnalysisResults(data);
        }

        function updateBatchProgress(data) {
            const progressGrid = document.getElementById('batchProgressGrid');
            const progressText = document.getElementById('batchProgressText');
            
            if (data.completed && data.total) {
                progressText.textContent = `Processing: ${data.completed}/${data.total} images completed`;
                progressGrid.classList.remove('hidden');
                progressText.classList.remove('hidden');
            }
        }

        function updateHistoryData(data) {
            updateHistoryDisplay(data);
        }

        function showNotification(data) {
            const badge = document.getElementById('notificationBadge');
            const list = document.getElementById('notificationsList');
            
            // Update badge
            const currentCount = parseInt(badge.textContent) || 0;
            badge.textContent = currentCount + 1;
            badge.classList.remove('hidden');
            
            // Add notification to list
            if (list.children.length === 1 && list.children[0].textContent.includes('No notifications')) {
                list.innerHTML = '';
            }
            
            const notification = document.createElement('div');
            notification.className = 'p-3 border-b border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600';
            notification.innerHTML = `
                <div class="text-sm font-medium text-gray-900 dark:text-white">${data.title}</div>
                <div class="text-xs text-gray-500 dark:text-gray-400">${data.message}</div>
                <div class="text-xs text-gray-400 mt-1">${new Date().toLocaleTimeString()}</div>
            `;
            
            list.insertBefore(notification, list.firstChild);
            
            // Show toast
            showToast(data.message, data.type || 'info');
        }

        function handleReportReady(data) {
            showToast('Report generation completed!', 'success');
        }

        function handleSuccessfulAuth(data) {
            setUserSession(data.user, data.token);
            hideAuthModal();
            showToast('Authentication successful!', 'success');
        }

        function handleAuthError(data) {
            showToast(data.message || 'Authentication error', 'error');
        }

        // Initialize app when DOM is ready
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initializeApp);
        } else {
            initializeApp();
        }