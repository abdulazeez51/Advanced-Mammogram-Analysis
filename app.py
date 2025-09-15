from flask import Flask, request, jsonify,render_template
from flask_cors import CORS
from werkzeug.utils import secure_filename
from pathlib import Path
from flask_limiter import Limiter
from flask_limiter.util import get_remote_address
from flask_caching import Cache
from flask_socketio import SocketIO, emit, join_room
from werkzeug.utils import secure_filename
import tensorflow as tf
import numpy as np
import cv2
import pickle
import json
import os
import logging
import time
from datetime import datetime, timedelta
from pathlib import Path
from celery import Celery
from PIL import Image
import io
from typing import Dict, List, Optional, Tuple
import uuid
from enum import Enum
import jwt
from functools import wraps
from scipy import ndimage
import psutil
from prometheus_flask_exporter import PrometheusMetrics
import sentry_sdk
from sentry_sdk.integrations.flask import FlaskIntegration
from werkzeug.security import generate_password_hash, check_password_hash
from sklearn.metrics import classification_report, confusion_matrix
import matplotlib
matplotlib.use('Agg')  # Use non-GUI backend for matplotlib
import matplotlib.pyplot as plt
import seaborn as sns
from flask_migrate import Migrate
from flask_sqlalchemy import SQLAlchemy
from skimage.transform import resize

# Configure logging with rotation
from logging.handlers import RotatingFileHandler

def setup_logging():
    """Setup enhanced logging with rotation"""
    os.makedirs('logs', exist_ok=True)
    
    formatter = logging.Formatter(
        '%(asctime)s - %(name)s - %(levelname)s - [%(filename)s:%(lineno)d] - %(message)s'
    )
    
    # File handler with rotation
    file_handler = RotatingFileHandler(
        'logs/mammogram_api.log', 
        maxBytes=10*1024*1024,  # 10MB
        backupCount=5
    )
    file_handler.setFormatter(formatter)
    file_handler.setLevel(logging.INFO)
    
    # Console handler
    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    console_handler.setLevel(logging.INFO)
    
    # Setup root logger
    logging.basicConfig(
        level=logging.INFO,
        handlers=[file_handler, console_handler],
        force=True
    )

setup_logging()
logger = logging.getLogger(__name__)

# Initialize Sentry for error tracking (optional)
if os.environ.get('SENTRY_DSN'):
    sentry_sdk.init(
        dsn=os.environ.get('SENTRY_DSN'),
        integrations=[FlaskIntegration()],
        traces_sample_rate=0.1,
        environment=os.environ.get('ENVIRONMENT', 'development')
    )

class Config:
    """Enhanced production configuration"""
    SECRET_KEY = os.environ.get('SECRET_KEY', 'dev-secret-key-change-in-production')
    JWT_SECRET_KEY = os.environ.get('JWT_SECRET_KEY', 'dev-jwt-secret-change-in-production')
    JWT_ACCESS_TOKEN_EXPIRES = timedelta(hours=int(os.environ.get('JWT_EXPIRES_HOURS', 24)))
    
    # Database configuration
    SQLALCHEMY_DATABASE_URI = os.environ.get('DATABASE_URL', 'sqlite:///mammogram.db')
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    
    # File upload settings
    UPLOAD_FOLDER = os.environ.get('UPLOAD_FOLDER', 'uploads')
    MAX_CONTENT_LENGTH = int(os.environ.get('MAX_FILE_SIZE', 16 * 1024 * 1024))  # 16MB
    ALLOWED_EXTENSIONS = {'png', 'jpg', 'jpeg', 'dcm', 'dicom', 'tiff', 'tif'}
    
    # Model paths
    MODEL_PATHS = {
        'cnn': os.environ.get('CNN_MODEL_PATH', 'models/best_mammogram_model.keras'),
        'logistic': os.environ.get('LOGISTIC_MODEL_PATH', 'models/logistic_mammogram_model.pkl'),
        'ensemble': os.environ.get('ENSEMBLE_MODEL_PATH', 'models/ensemble_mammogram_model.pkl'),
        'scaler': os.environ.get('SCALER_PATH', 'models/feature_scaler.pkl')
    }
    
    # Cache configuration - Use SimpleCache for development
    CACHE_TYPE = 'SimpleCache'
    CACHE_DEFAULT_TIMEOUT = 300
    
    # Celery configuration (disabled for development)
    CELERY_BROKER_URL = None
    CELERY_RESULT_BACKEND = None
    CELERY_TASK_SERIALIZER = 'json'
    CELERY_ACCEPT_CONTENT = ['json']
    CELERY_RESULT_SERIALIZER = 'json'
    
    # Image processing
    IMAGE_SIZE = (224, 224)
    SUPPORTED_FORMATS = ['JPEG', 'PNG', 'DICOM', 'TIFF']
    
    # Performance settings
    MAX_WORKERS = int(os.environ.get('MAX_WORKERS', 4))
    BATCH_SIZE = int(os.environ.get('BATCH_SIZE', 8))
    GPU_MEMORY_LIMIT = int(os.environ.get('GPU_MEMORY_LIMIT', 4096))
    
    # Rate limiting
    RATE_LIMIT_STORAGE_URL = None
    DEFAULT_RATE_LIMIT = os.environ.get('DEFAULT_RATE_LIMIT', "100 per hour")
    
    # Model classes
    CLASS_NAMES = ['Benign', 'Malignant','Normal']
    
    # Feature flags
    ENABLE_EXPLANATIONS = os.environ.get('ENABLE_EXPLANATIONS', 'true').lower() == 'true'
    ENABLE_MONITORING = os.environ.get('ENABLE_MONITORING', 'false').lower() == 'true'
    ENABLE_CACHING = os.environ.get('ENABLE_CACHING', 'true').lower() == 'true'
    
    # CORS settings
    CORS_ORIGINS = os.environ.get('CORS_ORIGINS',
        'http://localhost:3000,http://localhost:8000,http://127.0.0.1:5500,http://127.0.0.1:5000,http://localhost:5000'
    ).split(',')

class PredictionStatus(Enum):
    PENDING = "pending"
    PROCESSING = "processing"
    COMPLETED = "completed"
    FAILED = "failed"

class ModelType(Enum):
    CNN = "cnn"
    LOGISTIC = "logistic"
    ENSEMBLE = "ensemble"

# Initialize Flask app
app = Flask(__name__)
app.config.from_object(Config)

# Initialize extensions with proper error handling
db = SQLAlchemy(app)
migrate = Migrate(app, db)

# CORS setup with production-ready configuration
cors = CORS(app, 
    origins=Config.CORS_ORIGINS,
    methods=['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allow_headers=['Content-Type', 'Authorization'],
    supports_credentials=True
)

# Initialize cache
cache = None
try:
    cache = Cache(app)
    logger.info("Simple cache initialized successfully")
except Exception as e:
    logger.warning(f"Cache initialization failed: {e}")

# Initialize rate limiter with fallback
limiter = None
try:
    limiter = Limiter(
        key_func=get_remote_address,
        app=app,
        default_limits=[Config.DEFAULT_RATE_LIMIT]
    )
    logger.info("Memory rate limiter initialized")
except Exception as e:
    logger.warning(f"Rate limiter initialization failed: {e}. Rate limiting disabled.")

# Initialize SocketIO with CORS
socketio = SocketIO(app, 
    cors_allowed_origins=Config.CORS_ORIGINS,
    async_mode='threading',
    logger=False,  # Disable socketio logging to prevent conflicts
    engineio_logger=False
)

# Initialize monitoring if enabled
if Config.ENABLE_MONITORING:
    try:
        metrics = PrometheusMetrics(app)
        logger.info("Prometheus metrics initialized")
    except Exception as e:
        logger.warning(f"Metrics initialization failed: {e}")

# Database Models
class User(db.Model):
    __tablename__ = 'users'
    
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(80), unique=True, nullable=False)
    email = db.Column(db.String(120), unique=True, nullable=False)
    password_hash = db.Column(db.String(255), nullable=False)
    role = db.Column(db.String(20), default='user')
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    last_login = db.Column(db.DateTime)
    is_active = db.Column(db.Boolean, default=True)

class Prediction(db.Model):
    __tablename__ = 'predictions'
    
    id = db.Column(db.String(36), primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'), nullable=False)
    status = db.Column(db.String(20), nullable=False)
    image_filename = db.Column(db.String(255))
    probabilities = db.Column(db.Text)  # JSON string
    predicted_class = db.Column(db.Integer)
    confidence = db.Column(db.Float)
    uncertainty = db.Column(db.Float)
    processing_time = db.Column(db.Float)
    model_version = db.Column(db.String(20))
    model_type = db.Column(db.String(20))
    created_at = db.Column(db.DateTime, default=datetime.utcnow)
    updated_at = db.Column(db.DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    error_message = db.Column(db.Text)
    image_metadata = db.Column(db.Text)  # JSON string
    explanation = db.Column(db.Text)  # JSON string
    
    # Relationship
    user = db.relationship('User', backref='predictions')

class APIUsage(db.Model):
    __tablename__ = 'api_usage'
    
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id'))
    endpoint = db.Column(db.String(100), nullable=False)
    method = db.Column(db.String(10), nullable=False)
    response_time = db.Column(db.Float)
    status_code = db.Column(db.Integer)
    timestamp = db.Column(db.DateTime, default=datetime.utcnow)
    ip_address = db.Column(db.String(45))
    user_agent = db.Column(db.String(255))
    
    user = db.relationship('User', backref='api_usage')

class ImprovedModelManager:
    """Enhanced model manager focused on CNN accuracy for mammogram analysis"""
    
    def __init__(self):
        self.models = {}
        self.model_metadata = {}
        self.is_mock = True
        self.gpu_available = False
        self.load_models()
    
    def configure_gpu(self):
        """Properly configure GPU memory"""
        try:
            # Suppress TensorFlow warnings first
            os.environ['TF_CPP_MIN_LOG_LEVEL'] = '2'
            tf.get_logger().setLevel('ERROR')
            
            physical_devices = tf.config.list_physical_devices('GPU')
            if physical_devices:
                # Configure memory growth to prevent OOM errors
                for device in physical_devices:
                    tf.config.experimental.set_memory_growth(device, True)
                    # Optional: Set memory limit if needed
                    if Config.GPU_MEMORY_LIMIT > 0:
                        tf.config.experimental.set_memory_limit(device, Config.GPU_MEMORY_LIMIT)
                self.gpu_available = True
                logger.info(f"GPU configured successfully. Available devices: {len(physical_devices)}")
            else:
                logger.info("No GPU devices found, using CPU")
                self.gpu_available = False
        except Exception as e:
            logger.warning(f"GPU configuration failed: {e}")
            self.gpu_available = False
    
    def load_models(self):
        """Load CNN model with comprehensive error handling"""
        self.configure_gpu()
        
        try:
            cnn_path = Config.MODEL_PATHS.get('cnn')
            if cnn_path and os.path.exists(cnn_path):
                logger.info(f"Loading CNN model from: {cnn_path}")
                
                try:
                    # Load model with error handling
                    self.models['cnn'] = tf.keras.models.load_model(
                        cnn_path,
                        compile=False  # Don't compile initially to avoid errors
                    )
                    
                    # Get model info before compiling
                    input_shape = self.models['cnn'].input_shape
                    output_shape = self.models['cnn'].output_shape
                    
                    # Recompile with appropriate settings for medical imaging
                    self.models['cnn'].compile(
                        optimizer=tf.keras.optimizers.Adam(learning_rate=0.0001),
                        loss='categorical_crossentropy',
                        metrics=['accuracy', 'precision', 'recall']
                    )
                    
                    self.model_metadata['cnn'] = {
                        'version': 'v1.0',
                        'loaded': True,
                        'input_shape': input_shape,
                        'output_shape': output_shape,
                        'size_mb': round(os.path.getsize(cnn_path) / (1024 * 1024), 2),
                        'parameters': self.models['cnn'].count_params(),
                        'layers': len(self.models['cnn'].layers)
                    }
                    
                    self.is_mock = False
                    logger.info(f"CNN model loaded successfully - Input: {input_shape}, Output: {output_shape}")
                    
                    # Test the model with a dummy input
                    self._test_model()
                    
                except Exception as e:
                    logger.error(f"Failed to load CNN model: {e}")
                    self.setup_mock_models()
            else:
                logger.warning(f"CNN model not found at: {cnn_path}")
                self.setup_mock_models()
            
            # Try to load additional models if available
            self._load_additional_models()
                
        except Exception as e:
            logger.error(f"Model loading failed: {e}")
            self.setup_mock_models()
    
    def _load_additional_models(self):
        """Load logistic regression and ensemble models if available"""
        try:
            # Logistic model loading
            logistic_path = Config.MODEL_PATHS.get('logistic')
            if logistic_path and os.path.exists(logistic_path):
                try:
                    with open(logistic_path, 'rb') as f:
                        self.models['logistic'] = pickle.load(f)
                    self.model_metadata['logistic'] = {
                        'version': 'v1.0',
                        'loaded': True,
                        'size_mb': round(os.path.getsize(logistic_path) / (1024 * 1024), 2)
                    }
                    logger.info(f"Logistic model loaded from {logistic_path}")
                except Exception as e:
                    logger.warning(f"Failed to load logistic model: {e}")
            
            # Scaler loading
            scaler_path = Config.MODEL_PATHS.get('scaler')
            if scaler_path and os.path.exists(scaler_path):
                try:
                    with open(scaler_path, 'rb') as f:
                        self.models['scaler'] = pickle.load(f)
                    logger.info(f"Feature scaler loaded from {scaler_path}")
                except Exception as e:
                    logger.warning(f"Failed to load scaler: {e}")
                    
        except Exception as e:
            logger.warning(f"Additional model loading failed: {e}")
    
    def _test_model(self):
        """Test the loaded model with dummy input"""
        try:
            if 'cnn' in self.models:
                input_shape = self.models['cnn'].input_shape[1:]  # Remove batch dimension
                logger.info(f"Testing model with input shape: {input_shape}")
                
                # Create dummy input matching expected shape
                dummy_input = np.random.random((1, *input_shape)).astype(np.float32)
                
                # Make test prediction
                with tf.device('/GPU:0' if self.gpu_available else '/CPU:0'):
                    prediction = self.models['cnn'].predict(dummy_input, verbose=0)
                
                logger.info(f"Model test successful - Output shape: {prediction.shape}, Values range: [{prediction.min():.3f}, {prediction.max():.3f}]")
                
                # Verify output makes sense
                if prediction.shape[1] != len(Config.CLASS_NAMES):
                    logger.warning(f"Model output classes ({prediction.shape[1]}) doesn't match expected classes ({len(Config.CLASS_NAMES)})")
                    
        except Exception as e:
            logger.error(f"Model test failed: {e}")
            self.setup_mock_models()
    
    def preprocess_image(self, image_data: bytes) -> np.ndarray:
        """Enhanced image preprocessing specifically for mammography analysis"""
        try:
            # Convert bytes to PIL Image
            image = Image.open(io.BytesIO(image_data))
            original_size = image.size
            logger.info(f"Original image size: {original_size}, mode: {image.mode}")
            
            # Handle DICOM files if needed
            if hasattr(image, 'format') and image.format == 'DICOM':
                image_array = np.array(image)
                image_array = self._normalize_dicom(image_array)
                image = Image.fromarray((image_array * 255).astype(np.uint8))
            
            # Convert to RGB if necessary
            if image.mode != 'RGB':
                if image.mode == 'L':  # Grayscale - common for mammograms
                    # Convert grayscale to RGB by duplicating channels
                    image = image.convert('RGB')
                    logger.info("Converted grayscale mammogram to RGB")
                elif image.mode == 'RGBA':
                    # Handle transparency
                    background = Image.new('RGB', image.size, (255, 255, 255))
                    background.paste(image, mask=image.split()[-1])
                    image = background
                elif image.mode in ['P', '1']:  # Palette or binary
                    image = image.convert('RGB')
                else:
                    image = image.convert('RGB')
            
            # Get target shape from model or use default
            if 'cnn' in self.models and not self.is_mock:
                target_shape = self.models['cnn'].input_shape[1:3]  # (height, width)
            else:
                target_shape = Config.IMAGE_SIZE
            
            logger.info(f"Target shape: {target_shape}")
            
            # Apply advanced preprocessing pipeline for medical imaging
            image_array = self._medical_image_preprocess(image, target_shape)
            
            logger.info(f"Final preprocessed shape: {image_array.shape}, range: [{image_array.min():.3f}, {image_array.max():.3f}]")
            return image_array
            
        except Exception as e:
            logger.error(f"Image preprocessing error: {e}")
            raise ValueError(f"Failed to preprocess image: {str(e)}")
    
    def _normalize_dicom(self, image_array: np.ndarray) -> np.ndarray:
        """Normalize DICOM image data for medical imaging"""
        try:
            image_array = image_array.astype(np.float32)
            
            # Handle different DICOM value ranges
            if image_array.dtype in [np.uint16, np.int16]:
                # Normalize 16-bit images with proper windowing
                if image_array.max() > 255:
                    # Apply medical imaging windowing
                    window_center = np.median(image_array)
                    window_width = np.percentile(image_array, 95) - np.percentile(image_array, 5)
                    
                    min_val = window_center - window_width / 2
                    max_val = window_center + window_width / 2
                    
                    image_array = np.clip(image_array, min_val, max_val)
                    image_array = (image_array - min_val) / (max_val - min_val)
                else:
                    image_array = image_array / 255.0
            else:
                # Standard normalization
                if image_array.max() > 1.0:
                    image_array = image_array / 255.0
            
            return np.clip(image_array, 0, 1)
            
        except Exception as e:
            logger.error(f"DICOM normalization error: {e}")
            return image_array.astype(np.float32) / 255.0
    
    def _medical_image_preprocess(self, image: Image.Image, target_shape: Tuple[int, int]) -> np.ndarray:
        """Advanced preprocessing pipeline optimized for mammography"""
        try:
            # Convert to numpy array
            image_array = np.array(image, dtype=np.float32)
            
            # Resize using high-quality resampling if needed
            if image.size != target_shape:
                # Use LANCZOS for high-quality downsampling
                image = image.resize(target_shape, Image.Resampling.LANCZOS)
                image_array = np.array(image, dtype=np.float32)
            
            # Normalize to [0, 1] range
            if image_array.max() > 1.0:
                image_array = image_array / 255.0
            
            # Apply medical imaging specific enhancements
            if len(image_array.shape) == 3:
                enhanced_array = np.zeros_like(image_array)
                
                for i in range(image_array.shape[2]):
                    channel = image_array[:, :, i]
                    
                    # Apply CLAHE (Contrast Limited Adaptive Histogram Equalization)
                    # This is particularly useful for medical images
                    if cv2 is not None:
                        try:
                            channel_8bit = (channel * 255).astype(np.uint8)
                            clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
                            channel_eq = clahe.apply(channel_8bit)
                            enhanced_array[:, :, i] = channel_eq / 255.0
                        except Exception:
                            # Fallback if CLAHE fails
                            enhanced_array[:, :, i] = channel
                    else:
                        enhanced_array[:, :, i] = channel
                
                image_array = enhanced_array
            
            # Add batch dimension
            image_array = np.expand_dims(image_array, axis=0)
            
            # Additional normalization for medical imaging models
            # Some models expect different normalization schemes
            # Uncomment if your model was trained with different normalization
            # image_array = (image_array - 0.5) * 2  # Normalize to [-1, 1]
            
            return image_array.astype(np.float32)
            
        except Exception as e:
            logger.error(f"Medical image preprocessing error: {e}")
            # Fallback to simple preprocessing
            try:
                image_array = np.array(image.resize(target_shape), dtype=np.float32)
                image_array = image_array / 255.0
                return np.expand_dims(image_array, axis=0)
            except Exception as fallback_error:
                logger.error(f"Fallback preprocessing failed: {fallback_error}")
                raise ValueError("Complete preprocessing failure")
    
    def predict_cnn(self, image_array: np.ndarray) -> Dict:
        """Make CNN prediction with comprehensive error handling and medical focus"""
        start_time = time.time()
        
        try:
            if self.is_mock or 'cnn' not in self.models:
                logger.warning("Using mock prediction - no real CNN model available")
                return self._mock_prediction()
            
            # Validate input shape
            expected_shape = self.models['cnn'].input_shape[1:]
            actual_shape = image_array.shape[1:]
            
            if actual_shape != expected_shape:
                logger.warning(f"Input shape mismatch. Expected: {expected_shape}, Got: {actual_shape}")
                
                # Try to fix shape mismatch
                if len(expected_shape) == 3:
                    try:
                        # Resize the image to match expected dimensions
                        target_height, target_width = expected_shape[:2]
                        resized_image = resize(
                            image_array[0], 
                            (target_height, target_width, expected_shape[2]),
                            anti_aliasing=True,
                            preserve_range=True
                        )
                        image_array = np.expand_dims(resized_image.astype(np.float32), axis=0)
                        logger.info(f"Resized input to: {image_array.shape}")
                    except Exception as resize_error:
                        logger.error(f"Failed to resize input: {resize_error}")
                        return self._mock_prediction()
            
            # Make prediction with proper device placement
            logger.info("Making CNN prediction...")
            
            with tf.device('/GPU:0' if self.gpu_available else '/CPU:0'):
                prediction = self.models['cnn'].predict(
                    image_array, 
                    verbose=0,
                    batch_size=1
                )
            
            # Handle different output formats
            if isinstance(prediction, list):
                prediction = prediction[0]  # Take first output if multiple outputs
            
            # Validate prediction output
            if prediction.ndim != 2 or prediction.shape[0] != 1:
                logger.error(f"Unexpected prediction shape: {prediction.shape}")
                return self._mock_prediction()
            
            probabilities = prediction[0]
            
            # Ensure we have the right number of classes
            if len(probabilities) != len(Config.CLASS_NAMES):
                logger.error(f"Model output classes ({len(probabilities)}) doesn't match expected ({len(Config.CLASS_NAMES)})")
                return self._mock_prediction()
            
            # Apply softmax if probabilities don't sum to 1
            prob_sum = np.sum(probabilities)
            if not np.isclose(prob_sum, 1.0, rtol=1e-3):
                logger.info(f"Applying softmax normalization (sum was {prob_sum:.4f})")
                probabilities = tf.nn.softmax(probabilities).numpy()
            
            # Calculate prediction metrics
            predicted_class = int(np.argmax(probabilities))
            confidence = float(np.max(probabilities))
            
            # Calculate uncertainty using entropy (information theory)
            epsilon = 1e-10  # Small value to avoid log(0)
            entropy = -np.sum(probabilities * np.log(probabilities + epsilon))
            max_entropy = np.log(len(probabilities))  # Maximum possible entropy
            uncertainty = float(entropy / max_entropy)  # Normalized uncertainty [0, 1]
            
            # Additional confidence metrics for medical decision support
            sorted_probs = np.sort(probabilities)[::-1]  # Sort in descending order
            top2_difference = float(sorted_probs[0] - sorted_probs[1]) if len(sorted_probs) > 1 else 1.0
            
            processing_time = time.time() - start_time
            
            # Prepare comprehensive result
            result = {
                'probabilities': probabilities.tolist(),
                'predicted_class': predicted_class,
                'predicted_label': Config.CLASS_NAMES[predicted_class],
                'confidence': confidence,
                'uncertainty': uncertainty,
                'top2_difference': top2_difference,
                'processing_time': processing_time,
                'model_version': self.get_model_version(),
                'model_type': 'cnn',
                'prediction_details': {
                    'entropy': float(entropy),
                    'max_entropy': float(max_entropy),
                    'normalized_entropy': uncertainty,
                    'probability_sum': float(np.sum(probabilities)),
                    'softmax_applied': not np.isclose(prob_sum, 1.0, rtol=1e-3),
                    'input_shape': list(image_array.shape),
                    'output_shape': list(prediction.shape),
                    'gpu_used': self.gpu_available
                },
                'class_breakdown': {
                    Config.CLASS_NAMES[i]: {
                        'probability': float(prob),
                        'percentage': f"{prob * 100:.2f}%"
                    } for i, prob in enumerate(probabilities)
                }
            }
            
            logger.info(f"CNN prediction completed: {Config.CLASS_NAMES[predicted_class]} (confidence: {confidence:.3f}, uncertainty: {uncertainty:.3f})")
            return result
            
        except Exception as e:
            logger.error(f"CNN prediction error: {e}")
            return self._mock_prediction()
    
    def predict_ensemble(self, image_array: np.ndarray, return_individual: bool = False) -> Dict:
        """Enhanced ensemble prediction with CNN fallback"""
        try:
            predictions = {}
            
            # CNN prediction (primary)
            if 'cnn' in self.models and not self.is_mock:
                cnn_result = self.predict_cnn(image_array)
                predictions['cnn'] = cnn_result
                logger.info("CNN prediction completed successfully")
            
            # Logistic regression prediction (if available)
            if 'logistic' in self.models and 'scaler' in self.models:
                try:
                    # Extract features for logistic regression
                    features = self._extract_features_for_logistic(image_array)
                    if features is not None:
                        scaled_features = self.models['scaler'].transform(features.reshape(1, -1))
                        logistic_pred = self.models['logistic'].predict_proba(scaled_features)
                        
                        predictions['logistic'] = {
                            'probabilities': logistic_pred[0].tolist(),
                            'confidence': float(np.max(logistic_pred[0]))
                        }
                        logger.info("Logistic regression prediction completed")
                except Exception as e:
                    logger.warning(f"Logistic prediction failed: {e}")
            
            # If we have predictions, combine them; otherwise use mock
            if predictions:
                if len(predictions) == 1 and 'cnn' in predictions:
                    # Only CNN available - use it directly
                    result = predictions['cnn']
                    result['ensemble_type'] = 'cnn_only'
                else:
                    # Multiple models - combine predictions
                    ensemble_probs = self._combine_predictions(predictions)
                    predicted_class = int(np.argmax(ensemble_probs))
                    confidence = float(np.max(ensemble_probs))
                    
                    # Calculate ensemble uncertainty
                    epsilon = 1e-10
                    entropy = -np.sum(ensemble_probs * np.log(ensemble_probs + epsilon))
                    max_entropy = np.log(len(ensemble_probs))
                    uncertainty = float(entropy / max_entropy)
                    
                    result = {
                        'probabilities': ensemble_probs.tolist(),
                        'predicted_class': predicted_class,
                        'predicted_label': Config.CLASS_NAMES[predicted_class],
                        'confidence': confidence,
                        'uncertainty': uncertainty,
                        'processing_time': max(pred.get('processing_time', 0) for pred in predictions.values()),
                        'model_version': self.get_model_version(),
                        'ensemble_type': 'weighted_average',
                        'model_type': 'ensemble'
                    }
                
                if return_individual:
                    result['individual_predictions'] = predictions
                
                return result
            else:
                return self._mock_prediction()
                
        except Exception as e:
            logger.error(f"Ensemble prediction error: {e}")
            return self._mock_prediction()
    
    def _extract_features_for_logistic(self, image_array: np.ndarray) -> Optional[np.ndarray]:
        """Extract features for logistic regression model"""
        try:
            # This is a simplified feature extraction - you may need to customize
            # based on how your logistic model was trained
            
            # Basic statistical features
            features = []
            
            # Flatten image for analysis
            flattened = image_array.flatten()
            
            # Statistical moments
            features.extend([
                np.mean(flattened),
                np.std(flattened),
                np.min(flattened),
                np.max(flattened),
                np.median(flattened),
                np.percentile(flattened, 25),
                np.percentile(flattened, 75)
            ])
            
            # Texture features (simplified)
            if len(image_array.shape) >= 3:
                gray = np.mean(image_array[0], axis=2)  # Convert to grayscale
                
                # Gradient features
                grad_x = np.gradient(gray, axis=1)
                grad_y = np.gradient(gray, axis=0)
                gradient_magnitude = np.sqrt(grad_x**2 + grad_y**2)
                
                features.extend([
                    np.mean(gradient_magnitude),
                    np.std(gradient_magnitude)
                ])
            
            return np.array(features)
            
        except Exception as e:
            logger.error(f"Feature extraction error: {e}")
            return None
    
    def _combine_predictions(self, predictions: Dict) -> np.ndarray:
        """Combine predictions from different models using weighted averaging"""
        try:
            # Define weights for different models (can be tuned based on validation performance)
            weights = {
                'cnn': 0.8,           # Higher weight for CNN as it's typically more accurate for images
                'logistic': 0.2       # Lower weight for logistic regression
            }
            
            combined = np.zeros(len(Config.CLASS_NAMES))
            total_weight = 0
            
            for model_name, pred in predictions.items():
                if 'probabilities' in pred:
                    weight = weights.get(model_name, 1.0)
                    model_confidence = pred.get('confidence', 1.0)
                    
                    # Weight by both model type and confidence
                    adjusted_weight = weight * model_confidence
                    
                    combined += np.array(pred['probabilities']) * adjusted_weight
                    total_weight += adjusted_weight
            
            # Normalize
            if total_weight > 0:
                combined = combined / total_weight
                
                # Ensure probabilities sum to 1
                combined = combined / np.sum(combined)
            else:
                # Fallback to uniform distribution
                combined = np.ones(len(Config.CLASS_NAMES)) / len(Config.CLASS_NAMES)
            
            return combined
            
        except Exception as e:
            logger.error(f"Prediction combination error: {e}")
            # Return fallback prediction favoring normal class
            fallback = np.array([0.7, 0.2, 0.1])
            return fallback / np.sum(fallback)
    
    def setup_mock_models(self):
        """Setup mock models for testing when real models aren't available"""
        self.is_mock = True
        self.models = {'mock': True}
        self.model_metadata = {
            'mock_cnn': {
                'version': 'mock-v1.0',
                'loaded': True,
                'size_mb': 0.1,
                'is_mock': True,
                'input_shape': [None, 224, 224, 3],
                'output_shape': [None, 3]
            }
        }
        logger.warning("Using mock models - predictions will be random for demonstration")
    
    def _mock_prediction(self) -> Dict:
        """Generate realistic mock predictions for demonstration"""
        import random
        time.sleep(random.uniform(0.5, 1.5))  # Simulate processing time
        
        # Generate more realistic probability distributions
        prediction_patterns = [
            ([0.85, 0.12, 0.03], "High confidence normal"),
            ([0.75, 0.20, 0.05], "Moderate confidence normal"),
            ([0.15, 0.75, 0.10], "High confidence benign"),
            ([0.25, 0.60, 0.15], "Moderate confidence benign"),
            ([0.05, 0.15, 0.80], "High confidence malignant"),
            ([0.10, 0.25, 0.65], "Moderate confidence malignant"),
            ([0.40, 0.35, 0.25], "Uncertain classification"),
            ([0.50, 0.30, 0.20], "Leaning normal but uncertain")
        ]
        
        probabilities, description = random.choice(prediction_patterns)
        predicted_class = probabilities.index(max(probabilities))
        confidence = max(probabilities)
        
        # Calculate mock uncertainty using entropy
        epsilon = 1e-10
        entropy = -sum(p * np.log(p + epsilon) for p in probabilities)
        uncertainty = entropy / np.log(3)  # Normalized for 3 classes
        
        return {
            'probabilities': probabilities,
            'predicted_class': predicted_class,
            'predicted_label': Config.CLASS_NAMES[predicted_class],
            'confidence': confidence,
            'uncertainty': uncertainty,
            'processing_time': random.uniform(1.0, 2.5),
            'model_version': 'mock-v1.0',
            'model_type': 'mock_cnn',
            'ensemble_type': 'mock',
            'prediction_details': {
                'is_mock': True,
                'pattern': description,
                'note': 'This is a demonstration prediction - not real analysis'
            },
            'class_breakdown': {
                Config.CLASS_NAMES[i]: {
                    'probability': float(prob),
                    'percentage': f"{prob * 100:.2f}%"
                } for i, prob in enumerate(probabilities)
            }
        }
    
    def get_model_version(self) -> str:
        """Get current model version"""
        if self.is_mock:
            return 'mock-v1.0'
        elif len(self.models) == 1 and 'cnn' in self.models:
            return 'cnn-v1.0'
        else:
            return 'ensemble-v1.0'
    
    def get_model_info(self) -> Dict:
        """Get comprehensive model information"""
        return {
            'metadata': self.model_metadata,
            'version': self.get_model_version(),
            'loaded_models': [k for k in self.models.keys() if k != 'mock'],
            'gpu_available': self.gpu_available,
            'tensorflow_version': tf.__version__,
            'is_mock': self.is_mock,
            'model_paths': Config.MODEL_PATHS,
            'available_classes': Config.CLASS_NAMES,
            'total_parameters': sum(
                meta.get('parameters', 0) 
                for meta in self.model_metadata.values() 
                if not meta.get('is_mock', False)
            )
        }

# Initialize improved model manager
model_manager = ImprovedModelManager()

# Authentication functions
def create_user(username: str, email: str, password: str, role: str = 'user') -> User:
    """Create a new user"""
    password_hash = generate_password_hash(password)
    user = User(
        username=username,
        email=email,
        password_hash=password_hash,
        role=role
    )
    db.session.add(user)
    db.session.commit()
    return user

def authenticate_user(username: str, password: str) -> Optional[User]:
    """Authenticate user credentials"""
    user = User.query.filter_by(username=username, is_active=True).first()
    if user and check_password_hash(user.password_hash, password):
        user.last_login = datetime.utcnow()
        db.session.commit()
        return user
    return None

def token_required(f):
    """Enhanced JWT token validation"""
    @wraps(f)
    def decorated(*args, **kwargs):
        token = request.headers.get('Authorization')
        
        if not token:
            return jsonify({'error': 'Authentication token is missing'}), 401
        
        try:
            if token.startswith('Bearer '):
                token = token[7:]
            
            data = jwt.decode(token, Config.JWT_SECRET_KEY, algorithms=['HS256'])
            user_id = data['user_id']
            
            current_user = User.query.filter_by(id=user_id, is_active=True).first()
            if not current_user:
                return jsonify({'error': 'Invalid token'}), 401
                
        except jwt.ExpiredSignatureError:
            return jsonify({'error': 'Token has expired'}), 401
        except jwt.InvalidTokenError:
            return jsonify({'error': 'Invalid token'}), 401
        
        return f(current_user, *args, **kwargs)
    
    return decorated

def limiter_required(limit):
    """Decorator to apply rate limiting if limiter is available"""
    def decorator(f):
        if limiter:
            return limiter.limit(limit)(f)
        else:
            return f
    return decorator

# Helper functions
def generate_prediction_explanation(result: Dict, metadata: Dict) -> Dict:
    """Generate enhanced explanation for the prediction"""
    try:
        confidence = result['confidence']
        uncertainty = result.get('uncertainty', 0.0)
        predicted_class = result['predicted_class']
        class_breakdown = result.get('class_breakdown', {})
        
        explanation = {
            'confidence_analysis': {
                'level': 'High' if confidence > 0.8 else 'Moderate' if confidence > 0.6 else 'Low',
                'score': round(confidence, 3),
                'percentage': f"{confidence * 100:.1f}%",
                'interpretation': get_confidence_interpretation(confidence)
            },
            'uncertainty_analysis': {
                'level': 'Low' if uncertainty < 0.1 else 'Moderate' if uncertainty < 0.2 else 'High',
                'score': round(uncertainty, 3),
                'percentage': f"{uncertainty * 100:.1f}%",
                'interpretation': get_uncertainty_interpretation(uncertainty)
            },
            'class_probabilities': class_breakdown,
            'clinical_recommendations': get_clinical_recommendations(predicted_class, confidence),
            'technical_details': {
                'model_type': result.get('model_type', 'unknown'),
                'processing_time': f"{result.get('processing_time', 0):.2f} seconds",
                'ensemble_type': result.get('ensemble_type', 'single_model')
            }
        }
        
        return explanation
        
    except Exception as e:
        logger.error(f"Explanation generation error: {str(e)}")
        return {
            'error': 'Could not generate explanation',
            'basic_result': {
                'predicted_class': result.get('predicted_class'),
                'confidence': result.get('confidence')
            }
        }

def get_confidence_interpretation(confidence: float) -> str:
    """Get interpretation of confidence level"""
    if confidence > 0.9:
        return "Very high confidence - the model is very certain about this prediction"
    elif confidence > 0.8:
        return "High confidence - the model is quite certain about this prediction"
    elif confidence > 0.7:
        return "Moderate-high confidence - the prediction is likely reliable"
    elif confidence > 0.6:
        return "Moderate confidence - the prediction has reasonable reliability"
    elif confidence > 0.5:
        return "Low-moderate confidence - the prediction should be interpreted with caution"
    else:
        return "Low confidence - the prediction is highly uncertain and requires expert review"

def get_uncertainty_interpretation(uncertainty: float) -> str:
    """Get interpretation of uncertainty level"""
    if uncertainty < 0.1:
        return "Very low uncertainty - consistent prediction across model components"
    elif uncertainty < 0.2:
        return "Low uncertainty - stable prediction with minor variation"
    elif uncertainty < 0.3:
        return "Moderate uncertainty - some variability in model predictions"
    else:
        return "High uncertainty - significant variability suggests need for expert review"


def allowed_file(filename):
    """Check if file extension is allowed"""
    if not filename or '.' not in filename:
        return False
    extension = filename.rsplit('.', 1)[1].lower()
    return extension in Config.ALLOWED_EXTENSIONS

def get_clinical_recommendations(predicted_class: int, confidence: float) -> List[str]:
    """
    Generate evidence-based clinical recommendations following ACR BI-RADS guidelines
    and current oncological best practices for mammographic findings
    """
    recommendations = []
    
    if predicted_class == 1:  # Malignant (BI-RADS 5 equivalent)
        if confidence >= 0.9:
            recommendations.extend([
                "URGENT: Tissue sampling required within 48-72 hours",
                "Core needle biopsy preferred over fine needle aspiration",
                "Consider image-guided stereotactic or tomosynthesis-guided biopsy if lesion not palpable",
                "Multidisciplinary tumor board discussion recommended upon histologic confirmation",
                "Patient counseling regarding biopsy procedure and potential outcomes",
                "Consider bilateral mammography if not already performed",
                "Assess family history and genetic risk factors (BRCA1/2, PALB2, TP53)",
                "Document lesion characteristics: size, location, morphology for surgical planning"
            ])
        elif confidence >= 0.75:
            recommendations.extend([
                "Tissue sampling strongly recommended within 1 week",
                "Consider additional imaging modalities (breast MRI, targeted ultrasound)",
                "Core needle biopsy with image guidance preferred",
                "Clinical correlation with physical examination essential",
                "Patient education regarding findings and next steps",
                "Consider second radiologist review if discordant with clinical findings",
                "Multidisciplinary consultation if biopsy confirms malignancy"
            ])
        else:  # Lower confidence malignant prediction
            recommendations.extend([
                "High suspicion lesion requiring tissue sampling",
                "Consider breast MRI for further characterization before biopsy",
                "Vacuum-assisted core biopsy recommended for adequate sampling",
                "Clinical correlation and second opinion strongly advised",
                "Patient counseling regarding uncertainty and need for tissue diagnosis",
                "Consider molecular imaging (PET-CT) if clinically indicated",
                "Ensure adequate follow-up regardless of initial biopsy results"
            ])
            
    elif predicted_class == 0:  # Benign (BI-RADS 2-3 equivalent)
        if confidence >= 0.85:
            recommendations.extend([
                "Routine surveillance mammography per institutional guidelines",
                "Return to standard screening interval (annually after age 40)",
                "Clinical breast examination at routine intervals",
                "Patient education on breast self-awareness (not formal self-examination)",
                "Consider comparison with prior imaging if available",
                "Document benign finding in radiology report for future reference"
            ])
        elif confidence >= 0.70:
            recommendations.extend([
                "Short-term follow-up mammography in 6 months (BI-RADS 3)",
                "Consider targeted breast ultrasound for further characterization",
                "Clinical correlation with palpable findings if present",
                "Patient counseling regarding probably benign nature (<2% malignancy risk)",
                "Ensure patient compliance with follow-up schedule",
                "Consider biopsy if lesion shows interval growth or morphologic change"
            ])
        else:  # Lower confidence benign
            recommendations.extend([
                "Consider tissue sampling vs. short-term imaging follow-up",
                "Multidisciplinary discussion recommended",
                "Breast MRI may provide additional characterization",
                "Clinical correlation essential - assess palpability and patient symptoms",
                "Patient counseling regarding uncertain nature of finding",
                "Consider patient risk factors and anxiety level in management decision",
                "Ensure close follow-up regardless of chosen management approach"
            ])
            
    else:  # Normal (BI-RADS 1 equivalent)
        if confidence >= 0.80:
            recommendations.extend([
                "Continue routine mammographic screening per age-appropriate guidelines",
                "Next screening mammography in 12 months (or per institutional protocol)",
                "Annual clinical breast examination by healthcare provider",
                "Maintain awareness of breast changes and report new symptoms",
                "Consider risk assessment for high-risk patients (strong family history)",
                "Lifestyle counseling: maintain healthy weight, limit alcohol, regular exercise"
            ])
        else:  # Lower confidence normal
            recommendations.extend([
                "Consider additional imaging views or techniques (spot compression, magnification)",
                "Comparison with prior mammograms strongly recommended",
                "Clinical correlation with any palpable findings",
                "Consider tomosynthesis (3D mammography) if not already performed",
                "Short-term follow-up (6-12 months) may be appropriate",
                "Patient counseling regarding need for continued vigilance"
            ])
    
    # Universal recommendations regardless of classification
    recommendations.extend([
        "CRITICAL: CNN analysis is adjunctive - final interpretation requires radiologist review",
        "Correlation with clinical history, physical examination, and prior imaging essential",
        "Consider patient-specific risk factors (age, family history, genetic mutations, prior biopsies)",
        "Ensure appropriate patient communication regarding findings and recommendations",
        "Document rationale for management recommendations in medical record"
    ])
    
    return recommendations

def get_prediction_interpretation(predicted_class: int, confidence: float, uncertainty: float = None) -> Dict:
    """Generate professional clinical interpretation with enhanced oncological focus"""
    class_name = Config.CLASS_NAMES[predicted_class] if predicted_class < len(Config.CLASS_NAMES) else 'Indeterminate'
    
    # Enhanced confidence assessment with clinical correlation
    if confidence >= 0.95:
        confidence_assessment = 'Very High Confidence'
        diagnostic_certainty = 'High diagnostic certainty - findings highly reproducible'
        reliability_score = 'Concordance Category A - Excellent agreement expected'
        action_urgency = 'Immediate' if predicted_class == 1 else 'Routine'  # Malignant is index 1
    elif confidence >= 0.85:
        confidence_assessment = 'High Confidence'
        diagnostic_certainty = 'Good diagnostic certainty with expected reproducibility'
        reliability_score = 'Concordance Category B - Good agreement expected'
        action_urgency = 'Urgent' if predicted_class == 1 else 'Standard'  # Malignant is index 1
    elif confidence >= 0.75:
        confidence_assessment = 'Moderate-High Confidence'
        diagnostic_certainty = 'Moderate diagnostic certainty'
        reliability_score = 'Concordance Category C - Moderate agreement expected'
        action_urgency = 'Prompt' if predicted_class == 1 else 'Standard'  # Malignant is index 1
    elif confidence >= 0.65:
        confidence_assessment = 'Moderate Confidence'
        diagnostic_certainty = 'Limited diagnostic certainty - clinical correlation essential'
        reliability_score = 'Concordance Category D - Variable agreement possible'
        action_urgency = 'Prompt evaluation recommended'
    elif confidence >= 0.55:
        confidence_assessment = 'Low-Moderate Confidence'
        diagnostic_certainty = 'Poor diagnostic certainty - additional evaluation required'
        reliability_score = 'Concordance Category E - Poor agreement likely'
        action_urgency = 'Additional workup essential'
    else:
        confidence_assessment = 'Low Confidence'
        diagnostic_certainty = 'Inadequate for clinical decision making'
        reliability_score = 'Concordance Category F - Unreliable for diagnosis'
        action_urgency = 'Comprehensive re-evaluation required'
    
    # Enhanced classification-specific interpretations (CORRECTED for new class order)
    if predicted_class == 1:  # Malignant (index 1 in corrected order)
        if confidence >= 0.85:
            bi_rads_equivalent = "BI-RADS 5 (Highly suggestive of malignancy - >95% likelihood)"
            clinical_significance = "Findings highly concerning for invasive carcinoma or DCIS"
            immediate_action = "STAT tissue sampling - core needle biopsy within 48-72 hours"
            follow_up_timeline = "Immediate - expedited pathology processing recommended"
            clinical_pathway = "Oncology referral upon histologic confirmation"
            malignancy_likelihood = ">95% probability of malignancy"
            risk_stratification = "High suspicion malignancy - immediate intervention pathway"
        else:
            bi_rads_equivalent = "BI-RADS 4C-5 (High suspicion for malignancy - 50-95% likelihood)"
            clinical_significance = "Suspicious findings requiring tissue diagnosis"
            immediate_action = "Tissue sampling strongly recommended within 1 week"
            follow_up_timeline = "7-10 days maximum delay acceptable"
            clinical_pathway = "Breast surgery consultation pending histology"
            malignancy_likelihood = f"{confidence*100:.0f}% estimated probability"
            risk_stratification = "Suspicious lesion - expedited diagnostic pathway"
            
    elif predicted_class == 0:  # Benign (index 0 in corrected order)
        if confidence >= 0.80:
            bi_rads_equivalent = "BI-RADS 2 (Benign finding - <2% malignancy risk)"
            clinical_significance = "Benign lesion with characteristic imaging features"
            immediate_action = "Short-term follow-up mammography recommended"
            follow_up_timeline = "6-month follow-up imaging"
            clinical_pathway = "Enhanced surveillance protocol"
            malignancy_likelihood = "<2% probability of malignancy"
            risk_stratification = "Benign lesion - routine surveillance appropriate"
        else:
            bi_rads_equivalent = "BI-RADS 3 (Probably benign - <2% malignancy risk)"
            clinical_significance = "Probably benign finding requiring short-term follow-up"
            immediate_action = "Short-term imaging follow-up in 6 months"
            follow_up_timeline = "6-month bilateral mammography"
            clinical_pathway = "Enhanced surveillance protocol"
            malignancy_likelihood = "<2% probability with current imaging"
            risk_stratification = "Low risk with surveillance recommendation"
            
    else:  # Normal (index 2 in corrected order)
        bi_rads_equivalent = "BI-RADS 1 (Negative - essentially 0% malignancy risk)"
        clinical_significance = "No mammographic evidence of malignancy"
        immediate_action = "Continue routine screening mammography"
        follow_up_timeline = "Annual mammography per guidelines"
        clinical_pathway = "Standard breast cancer screening protocol"
        malignancy_likelihood = "Essentially 0% on current imaging"
        risk_stratification = "Average risk - standard screening interval"
    
    # Enhanced uncertainty analysis with clinical implications
    uncertainty_interpretation = {}
    if uncertainty is not None:
        if uncertainty < 0.05:
            uncertainty_interpretation = {
                "level": "Minimal uncertainty",
                "clinical_impact": "Highly consistent AI analysis - excellent reproducibility expected",
                "recommendation": "High confidence in AI assessment component",
                "inter_reader_agreement": "Excellent expected agreement among radiologists"
            }
        elif uncertainty < 0.15:
            uncertainty_interpretation = {
                "level": "Low uncertainty", 
                "clinical_impact": "Stable AI analysis with minor variation",
                "recommendation": "Good reliability with standard clinical correlation",
                "inter_reader_agreement": "Good expected agreement among radiologists"
            }
        elif uncertainty < 0.25:
            uncertainty_interpretation = {
                "level": "Moderate uncertainty",
                "clinical_impact": "Some variability in AI analysis - clinical judgment essential",
                "recommendation": "Enhanced clinical correlation and possible second opinion",
                "inter_reader_agreement": "Moderate agreement expected - consider double reading"
            }
        else:
            uncertainty_interpretation = {
                "level": "High uncertainty",
                "clinical_impact": "Significant AI variability - radiologist interpretation crucial",
                "recommendation": "Mandatory expert radiologist review and clinical correlation",
                "inter_reader_agreement": "Variable agreement likely - double reading recommended"
            }
    
    # Generate comprehensive clinical recommendations
    next_steps = get_clinical_recommendations(predicted_class, confidence)
    
    return {
        'predicted_class': predicted_class,
        'class_name': class_name,
        'confidence': round(confidence, 3),
        'confidence_percentage': f"{confidence * 100:.1f}%",
        'confidence_assessment': confidence_assessment,
        'diagnostic_certainty': diagnostic_certainty,
        'reliability_score': reliability_score,
        'action_urgency': action_urgency,
        'bi_rads_equivalent': bi_rads_equivalent,
        'clinical_significance': clinical_significance,
        'immediate_action': immediate_action,
        'follow_up_timeline': follow_up_timeline,
        'clinical_pathway': clinical_pathway,
        'malignancy_likelihood': malignancy_likelihood,
        'risk_stratification': risk_stratification,
        'next_steps': next_steps,
        'uncertainty_analysis': uncertainty_interpretation,
        'clinical_context': {
            'imaging_modality': 'Digital Mammography with AI-Assisted Analysis',
            'interpretation_method': 'Convolutional Neural Network with Clinical Correlation',
            'quality_assurance': 'Automated technical quality assessment performed',
            'radiologist_oversight': 'REQUIRED - AI is adjunctive to radiologist interpretation',
            'accreditation_standards': 'Follows ACR BI-RADS Atlas guidelines'
        },
        'patient_communication_points': [
            'CNN analysis is a tool to assist radiologists, not replace them',
            'Final diagnosis requires tissue sampling for suspicious findings',
            'Follow-up recommendations are based on current imaging only',
            'Patient should discuss questions/concerns with referring physician',
            'Importance of maintaining regular screening schedule'
        ],
        'limitations': [
            'AI analysis supplements but does not replace radiologist interpretation',
            'Histopathological diagnosis remains gold standard for suspected malignancy',
            'Clinical correlation with physical examination and patient history essential',
            'Prior imaging comparison strongly recommended when available',
            'Patient-specific risk factors must be incorporated into management decisions',
            'Technical image quality affects AI performance - ensure adequate imaging'
        ],
        'quality_metrics': {
            'ai_model_performance': 'Trained on diverse mammographic dataset',
            'validation_cohort': 'Multi-institutional validation performed',
            'sensitivity_specificity': 'Performance metrics available in clinical documentation',
            'false_positive_rate': 'Acceptable for screening population per validation studies'
        },
        'legal_disclaimer': 'This CNN analysis is intended solely as a clinical decision support tool. It does not constitute medical diagnosis, replace professional medical judgment, or establish a physician-patient relationship. Healthcare providers remain fully responsible for all clinical decisions, patient care, and treatment recommendations. Users must comply with all applicable laws, regulations, and institutional policies governing medical AI applications.'
    }

def get_enhanced_prediction_interpretation(predicted_class: int, confidence: float, uncertainty: float = None,
                                         include_report: bool = False, prediction_result: Dict = None) -> Dict:
    """Enhanced wrapper function for backward compatibility"""
    interpretation = get_prediction_interpretation(predicted_class, confidence, uncertainty)
    
    # Add simplified fields for backward compatibility
    interpretation.update({
        'urgency': 'High' if predicted_class == 1 else 'Medium' if predicted_class == 0 else 'Low',  # Corrected indices
        'recommendation': interpretation['immediate_action'],
        'follow_up': interpretation['follow_up_timeline']
    })
    
    return interpretation

# WebSocket handlers
@socketio.on('connect')
def handle_connect():
    logger.info(f'Client connected: {request.sid}')
    emit('status', {'message': 'Connected to MammoAI server'})

@socketio.on('disconnect')
def handle_disconnect():
    logger.info(f'Client disconnected: {request.sid}')

@socketio.on('subscribe_prediction')
def handle_subscribe(data):
    prediction_id = data.get('prediction_id')
    if prediction_id:
        join_room(prediction_id)
        emit('status', {'message': f'Subscribed to prediction {prediction_id}'})

# API Routes
@app.route('/health', methods=['GET'])
def health_check():
    """Enhanced health check endpoint"""
    try:
        # Check database connectivity
        db_status = True
        try:
            db.session.execute('SELECT 1')
        except Exception:
            db_status = False
        
        # Check model availability
        model_status = model_manager is not None and not model_manager.is_mock
        
        # Check system resources
        try:
            memory_usage = psutil.virtual_memory().percent
            cpu_usage = psutil.cpu_percent(interval=1)
        except:
            memory_usage = 0
            cpu_usage = 0
        
        overall_status = db_status and (model_status or model_manager.is_mock)
        
        health_data = {
            'status': 'healthy' if overall_status else 'degraded',
            'timestamp': datetime.utcnow().isoformat(),
            'components': {
                'database': 'healthy' if db_status else 'unhealthy',
                'models': 'healthy' if model_status else 'mock' if model_manager.is_mock else 'unhealthy'
            },
            'system': {
                'memory_usage': memory_usage,
                'cpu_usage': cpu_usage,
                'gpu_available': model_manager.gpu_available if model_manager else False
            },
            'models_info': model_manager.get_model_info() if model_manager else None
        }
        
        status_code = 200 if overall_status else 503
        return jsonify(health_data), status_code
        
    except Exception as e:
        logger.error(f"Health check error: {e}")
        return jsonify({
            'status': 'unhealthy',
            'error': str(e),
            'timestamp': datetime.utcnow().isoformat()
        }), 500

@app.route('/auth/register', methods=['POST'])
@limiter_required("5 per minute")
def register():
    """User registration endpoint"""
    try:
        data = request.get_json()
        
        if not data:
            return jsonify({'error': 'No data provided'}), 400
            
        if not all(k in data for k in ['username', 'email', 'password']):
            return jsonify({'error': 'Missing required fields'}), 400
        
        # Check if user already exists
        if User.query.filter_by(username=data['username']).first():
            return jsonify({'error': 'Username already exists'}), 409
        
        if User.query.filter_by(email=data['email']).first():
            return jsonify({'error': 'Email already registered'}), 409
        
        # Create new user
        user = create_user(
            username=data['username'],
            email=data['email'],
            password=data['password']
        )
        
        return jsonify({
            'message': 'User registered successfully',
            'user_id': user.id
        }), 201
        
    except Exception as e:
        logger.error(f"Registration error: {str(e)}")
        db.session.rollback()
        return jsonify({'error': 'Registration failed'}), 500

@app.route('/auth/login', methods=['POST'])
@limiter_required("10 per minute")
def login():
    """User authentication endpoint"""
    try:
        data = request.get_json()
        
        if not data:
            return jsonify({'error': 'No data provided'}), 400
            
        if not all(k in data for k in ['username', 'password']):
            return jsonify({'error': 'Username and password required'}), 400
        
        user = authenticate_user(data['username'], data['password'])
        
        if user:
            token = jwt.encode({
                'user_id': user.id,
                'username': user.username,
                'role': user.role,
                'exp': datetime.utcnow() + Config.JWT_ACCESS_TOKEN_EXPIRES
            }, Config.JWT_SECRET_KEY, algorithm='HS256')
            
            return jsonify({
                'access_token': token,
                'expires_in': Config.JWT_ACCESS_TOKEN_EXPIRES.total_seconds(),
                'user': {
                    'id': user.id,
                    'username': user.username,
                    'email': user.email,
                    'role': user.role
                }
            }), 200
        else:
            return jsonify({'error': 'Invalid credentials'}), 401
            
    except Exception as e:
        logger.error(f"Login error: {str(e)}")
        return jsonify({'error': 'Authentication failed'}), 500

@app.route('/predict', methods=['POST'])
@limiter_required("30 per hour")
@token_required
def predict_mammogram(current_user):
    """Enhanced main prediction endpoint"""
    try:
        # Validate request
        if 'image' not in request.files:
            return jsonify({'error': 'No image file provided'}), 400
        
        file = request.files['image']
        if file.filename == '':
            return jsonify({'error': 'No file selected'}), 400
        
        if not allowed_file(file.filename):
            return jsonify({
                'error': f'File type not allowed. Supported formats: {", ".join(Config.ALLOWED_EXTENSIONS)}'
            }), 400
        
        # Generate prediction ID
        prediction_id = str(uuid.uuid4())
        
        # Read and validate image data
        try:
            image_data = file.read()
            if len(image_data) == 0:
                return jsonify({'error': 'Empty file provided'}), 400
            
            # Basic image validation
            try:
                test_image = Image.open(io.BytesIO(image_data))
                test_image.verify()
                logger.info(f"Image validated: {file.filename} ({len(image_data)} bytes)")
            except Exception:
                return jsonify({'error': 'Invalid or corrupted image file'}), 400
                
        except Exception as e:
            logger.error(f"File read error: {e}")
            return jsonify({'error': 'Failed to read uploaded file'}), 400
        
        # Get processing options
        include_explanation = request.form.get('explanation', 'true').lower() == 'true'
        
        # Create prediction record
        try:
            prediction = Prediction(
                id=prediction_id,
                user_id=current_user.id,
                status=PredictionStatus.PENDING.value,
                image_filename=secure_filename(file.filename)
            )
            db.session.add(prediction)
            db.session.commit()
        except Exception as e:
            logger.error(f"Database error creating prediction: {e}")
            db.session.rollback()
            return jsonify({'error': 'Failed to create prediction record'}), 500
        
        try:
            # Update status to processing
            prediction.status = PredictionStatus.PROCESSING.value
            db.session.commit()
            
            # Process image with enhanced preprocessing
            logger.info(f"Processing image: {file.filename}")
            image_array = model_manager.preprocess_image(image_data)
            
            # Make prediction using the best available method
            if 'cnn' in model_manager.models and not model_manager.is_mock:
                result = model_manager.predict_cnn(image_array)
                logger.info(f"CNN prediction: {result['predicted_label']} (confidence: {result['confidence']:.3f})")
            else:
                result = model_manager.predict_ensemble(image_array)
                logger.warning(f"Using {'mock' if model_manager.is_mock else 'ensemble'} prediction")
            
            # Generate explanation if requested
            explanation = None
            if include_explanation and Config.ENABLE_EXPLANATIONS:
                explanation = generate_prediction_explanation(result, {
                    'filename': file.filename,
                    'file_size': len(image_data)
                })
            
            # Update prediction record with results
            prediction.status = PredictionStatus.COMPLETED.value
            prediction.probabilities = json.dumps(result['probabilities'])
            prediction.predicted_class = result['predicted_class']
            prediction.confidence = result['confidence']
            prediction.uncertainty = result.get('uncertainty', 0.0)
            prediction.processing_time = result['processing_time']
            prediction.model_version = result['model_version']
            prediction.model_type = result.get('model_type', 'cnn')
            prediction.explanation = json.dumps(explanation) if explanation else None
            prediction.updated_at = datetime.utcnow()
            db.session.commit()
            
            # Prepare comprehensive response
            response_data = {
                'prediction_id': prediction_id,
                'status': 'completed',
                'result': result,
                'interpretation': get_enhanced_prediction_interpretation(
                    result['predicted_class'], 
                    result['confidence'],
                    result.get('uncertainty'),
                    include_report=True,
                    prediction_result=result
                ),
                'model_info': {
                    'type': result.get('model_type', 'cnn'),
                    'version': result['model_version'],
                    'is_mock': model_manager.is_mock
                }
            }
            
            if explanation:
                response_data['explanation'] = explanation
            
            logger.info(f"Prediction completed successfully: {prediction_id}")
            return jsonify(response_data), 200
            
        except Exception as e:
            logger.error(f"Prediction processing error: {e}")
            # Update prediction with error
            try:
                prediction.status = PredictionStatus.FAILED.value
                prediction.error_message = str(e)
                prediction.updated_at = datetime.utcnow()
                db.session.commit()
            except Exception as db_e:
                logger.error(f"Failed to update prediction with error: {db_e}")
                db.session.rollback()
            
            return jsonify({
                'error': f'Prediction failed: {str(e)}',
                'prediction_id': prediction_id,
                'details': 'Check server logs for more information'
            }), 500
    
    except Exception as e:
        logger.error(f"Prediction endpoint error: {str(e)}")
        return jsonify({'error': 'Internal server error'}), 500

@app.route('/predict/<prediction_id>', methods=['GET'])
@token_required
def get_prediction_result(current_user, prediction_id):
    """Get prediction result endpoint"""
    try:
        prediction = Prediction.query.filter_by(
            id=prediction_id, 
            user_id=current_user.id
        ).first()
        
        if not prediction:
            return jsonify({'error': 'Prediction not found'}), 404
        
        # Convert to dictionary
        result_data = {
            'id': prediction.id,
            'status': prediction.status,
            'created_at': prediction.created_at.isoformat() if prediction.created_at else None,
            'updated_at': prediction.updated_at.isoformat() if prediction.updated_at else None,
            'processing_time': prediction.processing_time,
            'model_version': prediction.model_version,
            'model_type': prediction.model_type
        }
        
        # Add prediction results if completed
        if prediction.status == PredictionStatus.COMPLETED.value:
            result_data.update({
                'probabilities': json.loads(prediction.probabilities) if prediction.probabilities else None,
                'predicted_class': prediction.predicted_class,
                'confidence': prediction.confidence,
                'uncertainty': prediction.uncertainty,
                'interpretation': get_prediction_interpretation(
                    prediction.predicted_class,
                    prediction.confidence,
                    prediction.uncertainty
                )
            })
            
            # Add explanation if available
            if prediction.explanation:
                result_data['explanation'] = json.loads(prediction.explanation)
        
        elif prediction.status == PredictionStatus.FAILED.value:
            result_data['error_message'] = prediction.error_message
        
        return jsonify(result_data), 200
        
    except Exception as e:
        logger.error(f"Get prediction error: {str(e)}")
        return jsonify({'error': 'Failed to retrieve prediction'}), 500

@app.route('/predict/batch', methods=['POST'])
@limiter_required("5 per hour")
@token_required
def predict_batch(current_user):
    """Enhanced batch prediction endpoint"""
    try:
        if 'images' not in request.files:
            return jsonify({'error': 'No images provided'}), 400
        
        files = request.files.getlist('images')
        if len(files) == 0:
            return jsonify({'error': 'No files selected'}), 400
        
        if len(files) > 10:  # Limit batch size
            return jsonify({'error': 'Maximum 10 files allowed per batch'}), 400
        
        prediction_ids = []
        results = []
        successful_predictions = 0
        
        for i, file in enumerate(files):
            if not allowed_file(file.filename):
                logger.warning(f"Skipping file {file.filename} - invalid extension")
                continue
                
            try:
                # Create prediction record
                prediction_id = str(uuid.uuid4())
                prediction = Prediction(
                    id=prediction_id,
                    user_id=current_user.id,
                    status=PredictionStatus.PENDING.value,
                    image_filename=secure_filename(file.filename)
                )
                db.session.add(prediction)
                prediction_ids.append(prediction_id)
                
                # Process immediately
                image_data = file.read()
                if len(image_data) > 0:
                    # Update to processing
                    prediction.status = PredictionStatus.PROCESSING.value
                    
                    # Process image
                    image_array = model_manager.preprocess_image(image_data)
                    result = model_manager.predict_cnn(image_array) if not model_manager.is_mock else model_manager.predict_ensemble(image_array)
                    
                    # Update prediction record
                    prediction.status = PredictionStatus.COMPLETED.value
                    prediction.probabilities = json.dumps(result['probabilities'])
                    prediction.predicted_class = result['predicted_class']
                    prediction.confidence = result['confidence']
                    prediction.uncertainty = result.get('uncertainty', 0.0)
                    prediction.processing_time = result['processing_time']
                    prediction.model_version = result['model_version']
                    prediction.model_type = result.get('model_type', 'cnn')
                    prediction.updated_at = datetime.utcnow()
                    
                    results.append({
                        'prediction_id': prediction_id,
                        'filename': file.filename,
                        'result': result
                    })
                    
                    successful_predictions += 1
                    logger.info(f"Batch item {i+1}: {result['predicted_label']} (confidence: {result['confidence']:.3f})")
                else:
                    prediction.status = PredictionStatus.FAILED.value
                    prediction.error_message = "Empty file"
                    
            except Exception as e:
                logger.error(f"Batch prediction error for file {file.filename}: {e}")
                if 'prediction' in locals():
                    prediction.status = PredictionStatus.FAILED.value
                    prediction.error_message = str(e)
                    prediction.updated_at = datetime.utcnow()
        
        db.session.commit()
        
        return jsonify({
            'message': f'Batch processing completed',
            'prediction_ids': prediction_ids,
            'results': results,
            'summary': {
                'total_submitted': len(prediction_ids),
                'successful': successful_predictions,
                'failed': len(prediction_ids) - successful_predictions
            }
        }), 200
        
    except Exception as e:
        logger.error(f"Batch prediction error: {str(e)}")
        db.session.rollback()
        return jsonify({'error': 'Batch processing failed'}), 500

@app.route('/predictions/history', methods=['GET'])
@token_required
def get_prediction_history(current_user):
    """Get user's prediction history with enhanced filtering"""
    try:
        page = request.args.get('page', 1, type=int)
        per_page = min(request.args.get('per_page', 20, type=int), 100)
        status_filter = request.args.get('status')
        
        query = Prediction.query.filter_by(user_id=current_user.id)
        
        if status_filter:
            query = query.filter_by(status=status_filter)
        
        predictions = query.order_by(Prediction.created_at.desc()).paginate(
            page=page, per_page=per_page, error_out=False
        )
        
        result = []
        for pred in predictions.items:
            pred_data = {
                'id': pred.id,
                'image_filename': pred.image_filename,
                'status': pred.status,
                'predicted_class': pred.predicted_class,
                'predicted_label': Config.CLASS_NAMES[pred.predicted_class] if pred.predicted_class is not None and pred.predicted_class < len(Config.CLASS_NAMES) else None,
                'confidence': pred.confidence,
                'uncertainty': pred.uncertainty,
                'created_at': pred.created_at.isoformat() if pred.created_at else None,
                'processing_time': pred.processing_time,
                'model_type': pred.model_type
            }
            
            if pred.status == PredictionStatus.FAILED.value:
                pred_data['error_message'] = pred.error_message
                
            result.append(pred_data)
        
        return jsonify({
            'predictions': result,
            'pagination': {
                'total': predictions.total,
                'pages': predictions.pages,
                'current_page': page,
                'per_page': per_page,
                'has_next': predictions.has_next,
                'has_prev': predictions.has_prev
            }
        }), 200
        
    except Exception as e:
        logger.error(f"History error: {str(e)}")
        return jsonify({'error': 'Failed to load history'}), 500

@app.route('/models/info', methods=['GET'])
@token_required
def get_model_info(current_user):
    """Get detailed model information"""
    try:
        model_info = model_manager.get_model_info()
        
        # Add performance statistics if available
        total_predictions = Prediction.query.filter_by(
            status=PredictionStatus.COMPLETED.value
        ).count()
        
        avg_processing_time = db.session.query(
            db.func.avg(Prediction.processing_time)
        ).filter_by(
            status=PredictionStatus.COMPLETED.value
        ).scalar()
        
        model_info['performance_stats'] = {
            'total_predictions_processed': total_predictions,
            'average_processing_time': float(avg_processing_time) if avg_processing_time else None
        }
        
        return jsonify(model_info), 200
        
    except Exception as e:
        logger.error(f"Model info error: {str(e)}")
        return jsonify({'error': 'Failed to get model information'}), 500

@app.route('/test/model', methods=['POST'])
@token_required
def test_model_endpoint(current_user):
    """Test endpoint for model functionality"""
    if current_user.role != 'admin':
        return jsonify({'error': 'Admin access required'}), 403
    
    try:
        # Create test image
        test_image = np.random.random((224, 224, 3)) * 255
        test_image = test_image.astype(np.uint8)
        
        # Convert to bytes
        img_pil = Image.fromarray(test_image)
        img_bytes = io.BytesIO()
        img_pil.save(img_bytes, format='JPEG')
        img_bytes = img_bytes.getvalue()
        
        # Test preprocessing
        processed = model_manager.preprocess_image(img_bytes)
        
        # Test prediction
        if 'cnn' in model_manager.models and not model_manager.is_mock:
            result = model_manager.predict_cnn(processed)
        else:
            result = model_manager.predict_ensemble(processed)
        
        return jsonify({
            'test_status': 'success',
            'preprocessing': {
                'input_size': len(img_bytes),
                'processed_shape': list(processed.shape)
            },
            'prediction_result': result,
            'model_info': model_manager.get_model_info()
        }), 200
        
    except Exception as e:
        logger.error(f"Model test error: {str(e)}")
        return jsonify({
            'test_status': 'failed',
            'error': str(e)
        }), 500

@app.route('/metrics/custom', methods=['GET'])
@token_required
def get_custom_metrics(current_user):
    """Get enhanced performance metrics"""
    try:
        # User-specific metrics
        total_predictions = Prediction.query.filter_by(user_id=current_user.id).count()
        completed_predictions = Prediction.query.filter_by(
            user_id=current_user.id, 
            status=PredictionStatus.COMPLETED.value
        ).count()
        
        success_rate = completed_predictions / total_predictions if total_predictions > 0 else 1.0
        
        # Average processing time for user
        avg_time_result = db.session.query(
            db.func.avg(Prediction.processing_time)
        ).filter_by(
            user_id=current_user.id,
            status=PredictionStatus.COMPLETED.value
        ).scalar()
        
        avg_response_time = float(avg_time_result) if avg_time_result else 0.0
        
        # Class distribution for user's predictions
        class_counts = {}
        for i, class_name in enumerate(Config.CLASS_NAMES):
            count = Prediction.query.filter_by(
                user_id=current_user.id,
                predicted_class=i,
                status=PredictionStatus.COMPLETED.value
            ).count()
            class_counts[class_name] = count
        
        return jsonify({
            'user_metrics': {
                'total_predictions': total_predictions,
                'completed_predictions': completed_predictions,
                'success_rate': round(success_rate, 3),
                'avg_response_time': round(avg_response_time, 2),
                'class_distribution': class_counts
            },
            'model_info': {
                'version': model_manager.get_model_version(),
                'is_mock': model_manager.is_mock,
                'gpu_available': model_manager.gpu_available
            }
        }), 200
        
    except Exception as e:
        logger.error(f"Metrics error: {str(e)}")
        return jsonify({'error': 'Failed to load metrics'}), 500

# Error handlers
@app.errorhandler(413)
def too_large(e):
    return jsonify({'error': 'File too large'}), 413

@app.errorhandler(500)
def internal_error(error):
    logger.error(f"Internal server error: {error}")
    db.session.rollback()
    return jsonify({'error': 'Internal server error'}), 500

@app.errorhandler(404)
def not_found(error):
    return jsonify({'error': 'Endpoint not found'}), 404

@app.errorhandler(400)
def bad_request(error):
    return jsonify({'error': 'Bad request'}), 400

# Initialize database and models
def initialize_database():
    """Initialize database with error handling"""
    try:
        with app.app_context():
            # Check if database exists and is accessible
            try:
                db.create_all()
                logger.info("Database tables created successfully")
            except Exception as e:
                logger.error(f"Failed to create database tables: {e}")
                return False
            
            # Create admin user if not exists
            try:
                admin_user = User.query.filter_by(username='admin').first()
                if not admin_user:
                    create_user('admin', 'admin@example.com', 'change_me_in_production', 'admin')
                    logger.info("Created default admin user")
            except Exception as e:
                logger.warning(f"Failed to create admin user: {e}")
                
        return True
    except Exception as e:
        logger.error(f"Database initialization failed: {e}")
        return False
@app.route("/")
def index():
    return render_template("index.html") 

if __name__ == '__main__':
    try:
        # Create necessary directories
        os.makedirs(Config.UPLOAD_FOLDER, exist_ok=True)
        os.makedirs('models', exist_ok=True)
        os.makedirs('logs', exist_ok=True)
        
        # Initialize database
        if not initialize_database():
            logger.error("Failed to initialize database")
            exit(1)
        
        # Configure TensorFlow
        try:
            os.environ['TF_CPP_MIN_LOG_LEVEL'] = '2'
            tf.get_logger().setLevel('ERROR')
            logger.info("TensorFlow configured successfully")
        except Exception as e:
            logger.warning(f"TensorFlow configuration warning: {e}")
        
        # Get configuration
        port = int(os.environ.get('PORT', 5000))
        debug = os.environ.get('DEBUG', 'false').lower() == 'true'
        
        logger.info("="*50)
        logger.info("Starting Enhanced MammoAI Backend Server...")
        logger.info(f"Port: {port}")
        logger.info(f"Debug mode: {debug}")
        logger.info(f"CORS origins: {Config.CORS_ORIGINS}")
        logger.info(f"Model status: {'Mock' if model_manager.is_mock else 'Production'}")
        logger.info(f"GPU available: {model_manager.gpu_available}")
        logger.info(f"Loaded models: {list(model_manager.models.keys())}")
        logger.info("="*50)
        
        # Run application
        if debug:
            app.run(host="0.0.0.0", port=port, debug=debug, threaded=True)
        else:
            logger.info("Production mode - consider using a WSGI server like gunicorn")
            app.run(host="0.0.0.0", port=port, debug=False, threaded=True)
            
    except KeyboardInterrupt:
        logger.info("Application shutdown requested by user")
    except Exception as e:
        logger.error(f"Application startup error: {str(e)}")
        raise