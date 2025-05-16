import * as THREE from './node_modules/three/build/three.module.js';
import { OrbitControls } from './node_modules/three/examples/jsm/controls/OrbitControls.js';

// Initialize Three.js scene, camera, and renderer
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a1a);

// Add grid
const gridSize = 0.5; // Half unit grid
const gridDivisions = 40; // Increased divisions for finer grid
const gridHelper = new THREE.GridHelper(20, gridDivisions, 0x444444, 0x222222);
gridHelper.material.opacity = 0.3;
gridHelper.material.transparent = true;
scene.add(gridHelper);

const camera = new THREE.PerspectiveCamera(
    75, // Field of view
    window.innerWidth / window.innerHeight, // Aspect ratio
    0.1, // Near plane
    1000 // Far plane
);
camera.position.set(5, 5, 5);
camera.lookAt(0, 0, 0);

const renderer = new THREE.WebGLRenderer({
    canvas: document.querySelector('#scene'),
    antialias: true
});
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(window.devicePixelRatio);

// Add OrbitControls for camera manipulation
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.05;

// Create materials
const defaultMaterial = new THREE.MeshPhongMaterial({
    color: 0x888888,  // Gray color
    flatShading: true
});

const selectedMaterial = new THREE.MeshPhongMaterial({
    color: 0x888888,  // Gray color
    flatShading: true,
    transparent: true,
    opacity: 0.8
});

// Create outline material
const outlineMaterial = new THREE.MeshBasicMaterial({
    color: 0x00ff00,
    side: THREE.BackSide,
    transparent: true,
    opacity: 0.8
});

// Create edge material
const edgeMaterial = new THREE.LineBasicMaterial({
    color: 0x000000,
    linewidth: 1
});

// Function to create edges for a box
function createEdges(geometry) {
    const edges = new THREE.EdgesGeometry(geometry, 30); // 30-degree threshold
    return new THREE.LineSegments(edges, edgeMaterial);
}

// Function to create a new block
function createBlock() {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const block = new THREE.Mesh(geometry, defaultMaterial);
    block.position.set(0, 0.5, 0); // Position slightly above the grid
    
    // Create outline mesh
    const outlineMesh = new THREE.Mesh(geometry, outlineMaterial);
    outlineMesh.scale.multiplyScalar(1.1); // Make outline slightly larger
    outlineMesh.visible = false;
    block.outline = outlineMesh;
    block.add(outlineMesh);
    
    // Add edges
    const edges = createEdges(geometry);
    block.edges = edges;
    block.add(edges);
    
    scene.add(block);
    return block;
}

// Create initial cube
let selectedBlock = createBlock();
let blocks = [selectedBlock];

// Add lighting
const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
scene.add(ambientLight);

const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
directionalLight.position.set(5, 5, 5);
scene.add(directionalLight);

// Add coordinate helper
const axesHelper = new THREE.AxesHelper(3);
scene.add(axesHelper);

// Handle window resize
window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
});

// Control state
let currentTool = null;
let isDragging = false;
let previousMousePosition = {
    x: 0,
    y: 0
};

// Tool parameters
const TRANSLATE_SPEED = 0.01;
const ROTATE_SPEED = 0.01;
const SCALE_SPEED = 0.01;

// Context menu
let contextMenu = null;

function createContextMenu(x, y) {
    // Remove existing context menu if any
    removeContextMenu();
    
    // Create context menu
    contextMenu = document.createElement('div');
    contextMenu.className = 'context-menu';
    contextMenu.style.left = `${x}px`;
    contextMenu.style.top = `${y}px`;
    
    const menuItems = [
        { label: 'Move', shortcut: 'G', action: () => activateTool('translate') },
        { label: 'Rotate', shortcut: 'R', action: () => activateTool('rotate') },
        { label: 'Scale', shortcut: 'S', action: () => activateTool('scale') },
        { label: 'New Block', shortcut: 'N', action: createNewBlock },
        { label: 'Delete', shortcut: 'Del', action: deleteSelectedBlock, danger: true }
    ];
    
    menuItems.forEach(item => {
        const menuItem = document.createElement('div');
        menuItem.className = `context-menu-item${item.danger ? ' danger' : ''}`;
        menuItem.innerHTML = `
            ${item.label}
            <span class="shortcut">${item.shortcut}</span>
        `;
        menuItem.addEventListener('click', () => {
            item.action();
            removeContextMenu();
        });
        contextMenu.appendChild(menuItem);
});

    document.body.appendChild(contextMenu);
}

function removeContextMenu() {
    if (contextMenu) {
        contextMenu.remove();
        contextMenu = null;
    }
}

// Update mode info
const modeInfo = document.querySelector('.mode-info');
function updateModeInfo(mode) {
    modeInfo.textContent = mode ? `${mode} Mode (Left Click + Drag)` : 'Camera Mode (Right Click + Drag to Orbit)';
}

// Handle block selection
function selectBlock(block) {
    if (selectedBlock) {
        selectedBlock.material = defaultMaterial;
        selectedBlock.outline.visible = false;
    }
    selectedBlock = block;
    if (selectedBlock) {
        selectedBlock.material = selectedMaterial;
        selectedBlock.outline.visible = true;
    }
}

// Handle block deletion
function deleteSelectedBlock() {
    if (selectedBlock) {
        scene.remove(selectedBlock);
        blocks = blocks.filter(block => block !== selectedBlock);
        selectedBlock = blocks.length > 0 ? blocks[blocks.length - 1] : null;
        if (selectedBlock) {
            selectBlock(selectedBlock);
        }
    }
}

// Handle new block creation
function createNewBlock() {
    const block = createBlock();
    blocks.push(block);
    selectBlock(block);
}

// Activate tool
function activateTool(tool) {
    const button = document.querySelector(`[data-tool="${tool}"]`);
    if (button) {
        button.click();
    }
}

// Handle keyboard shortcuts
window.addEventListener('keydown', (event) => {
    const toolMap = {
        'g': 'translate',
        'r': 'rotate',
        's': 'scale'
    };
    
    if (toolMap[event.key.toLowerCase()]) {
        const tool = toolMap[event.key.toLowerCase()];
        
        // Toggle tool state
        if (currentTool === tool) {
            currentTool = null;
            updateModeInfo(null);
            document.body.className = '';
        } else {
            currentTool = tool;
            document.body.className = `cursor-${tool}`;
            updateModeInfo(tool.charAt(0).toUpperCase() + tool.slice(1));
        }
    } else if (event.key.toLowerCase() === 'n') {
        createNewBlock();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
        deleteSelectedBlock();
    }
});

// Handle action buttons
document.getElementById('new-block').addEventListener('click', createNewBlock);
document.getElementById('delete-block').addEventListener('click', deleteSelectedBlock);

// Handle mouse events
renderer.domElement.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    createContextMenu(event.clientX, event.clientY);
});

document.addEventListener('click', (event) => {
    if (!event.target.closest('.context-menu')) {
        removeContextMenu();
    }
});

renderer.domElement.addEventListener('mousedown', (event) => {
    if (event.button === 0 && currentTool) { // Left click and tool selected
        isDragging = true;
        previousMousePosition = {
            x: event.clientX,
            y: event.clientY
        };
        controls.enabled = false;
    }
});

window.addEventListener('mousemove', (event) => {
    if (!isDragging || !selectedBlock) return;

    const deltaMove = {
        x: event.clientX - previousMousePosition.x,
        y: event.clientY - previousMousePosition.y
    };

    if (currentTool === 'translate') {
        selectedBlock.position.x += deltaMove.x * TRANSLATE_SPEED;
        selectedBlock.position.y -= deltaMove.y * TRANSLATE_SPEED;
    } else if (currentTool === 'rotate') {
        selectedBlock.rotation.y += deltaMove.x * ROTATE_SPEED;
        selectedBlock.rotation.x += deltaMove.y * ROTATE_SPEED;
    } else if (currentTool === 'scale') {
        const scaleFactor = 1 + (deltaMove.x + deltaMove.y) * SCALE_SPEED;
        selectedBlock.scale.multiplyScalar(scaleFactor);
        selectedBlock.outline.scale.copy(selectedBlock.scale).multiplyScalar(1.1);
    }

    previousMousePosition = {
        x: event.clientX,
        y: event.clientY
    };
});

window.addEventListener('mouseup', () => {
    isDragging = false;
    controls.enabled = true;
});

// Animation loop
function animate() {
  requestAnimationFrame(animate);
    controls.update();
  renderer.render(scene, camera);
}

// Start the animation loop
animate();

// Hand tracking variables
let isHandTrackingEnabled = false;
let videoElement = null;
let handTrackingInterval = null;
let webcamContainer = null;

// Initialize video capture
function initializeHandTracking() {
    if (!videoElement) {
        // Create webcam container
        webcamContainer = document.createElement('div');
        webcamContainer.className = 'webcam-container hidden';
        document.body.appendChild(webcamContainer);
        
        // Create video element
        videoElement = document.createElement('video');
        videoElement.style.transform = 'scaleX(-1)'; // Mirror the video
        videoElement.autoplay = true;
        videoElement.playsInline = true;
        webcamContainer.appendChild(videoElement);
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        console.error("getUserMedia is not supported in this browser");
        return;
    }

    navigator.mediaDevices.getUserMedia({ 
        video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            facingMode: "user"
        } 
    })
    .then(stream => {
        videoElement.srcObject = stream;
        return videoElement.play();
    })
    .then(() => {
        webcamContainer.classList.remove('hidden');
        startHandTracking();
    })
    .catch(err => {
        console.error("Error accessing webcam:", err);
        alert("Failed to access webcam. Please make sure you have a webcam connected and have granted camera permissions.");
    });
}

// Start hand tracking
function startHandTracking() {
    if (handTrackingInterval) return;
    
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    
    let consecutiveErrors = 0;
    const maxConsecutiveErrors = 5;
    
    handTrackingInterval = setInterval(() => {
        if (!videoElement || !videoElement.videoWidth) {
            console.log('Video not ready yet');
            return;
        }

        // Set canvas size to match video
        canvas.width = videoElement.videoWidth;
        canvas.height = videoElement.videoHeight;
        
        try {
            // Draw video frame to canvas
            context.drawImage(videoElement, 0, 0);
            
            // Convert canvas to base64
            const imageData = canvas.toDataURL('image/jpeg', 0.5);
            
            // Send to backend
            fetch('http://localhost:5001/api/hand-tracking', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    image: imageData
                })
            })
            .then(response => {
                if (!response.ok) {
                    throw new Error(`HTTP error! status: ${response.status}`);
                }
                return response.json();
            })
            .then(data => {
                if (data.success && data.tracking_data && data.tracking_data.gestures.length > 0) {
                    consecutiveErrors = 0; // Reset error counter on success
                    handleGestures(data.tracking_data.gestures);
                } else if (!data.success) {
                    console.error('Hand tracking failed:', data.error);
                }
            })
            .catch(err => {
                console.error("Error in hand tracking:", err);
                consecutiveErrors++;
                
                if (consecutiveErrors >= maxConsecutiveErrors) {
                    console.error("Too many consecutive errors, restarting hand tracking...");
                    stopHandTracking();
                    setTimeout(() => {
                        initializeHandTracking();
                    }, 1000);
                }
                
                if (err.message.includes('Failed to fetch')) {
                    console.error("Backend server might be down or unreachable");
                }
            });
        } catch (err) {
            console.error("Error capturing video frame:", err);
        }
    }, 100); // 10 fps
}

// Stop hand tracking
function stopHandTracking() {
    if (handTrackingInterval) {
        clearInterval(handTrackingInterval);
        handTrackingInterval = null;
    }
    if (videoElement && videoElement.srcObject) {
        videoElement.srcObject.getTracks().forEach(track => track.stop());
    }
    if (webcamContainer) {
        webcamContainer.classList.add('hidden');
    }
}

// Add gesture feedback elements
const gestureIndicator = document.createElement('div');
gestureIndicator.className = 'gesture-indicator';
document.body.appendChild(gestureIndicator);

// Add state for gesture tracking
let previousRotationAngle = null;
let previousScaleY = null;
let initialCameraPosition = new THREE.Vector3(5, 5, 5);
let initialCameraTarget = new THREE.Vector3(0, 0, 0);

// Add state for tracking previous finger positions
let previousFingerPositions = {
    x: null,
    y: null
};

// Handle gestures
function handleGestures(gestureData) {
    if (!gestureData || !gestureData.length || !gestureData[0]) return;
    
    const handData = gestureData[0];
    const { gestures, controls } = handData;
    
    if (!gestures || !controls) return;
    
    // Camera control with single finger position
    if (controls.camera) {
        updateGestureIndicator('camera');
        
        // Calculate spherical coordinates for camera position
        const radius = 10; // Fixed distance from center
        const theta = (controls.camera.x - 0.5) * Math.PI * 2; // Horizontal rotation (-π to π)
        const phi = (controls.camera.y - 0.5) * Math.PI; // Vertical rotation (-π/2 to π/2)
        
        // Convert spherical to Cartesian coordinates
        const targetX = radius * Math.sin(theta) * Math.cos(phi);
        const targetY = radius * Math.sin(phi);
        const targetZ = radius * Math.cos(theta) * Math.cos(phi);
        
        // Create target camera position
        const targetPosition = new THREE.Vector3(targetX, targetY, targetZ);
        
        // Smoothly interpolate camera position
        const lerpFactor = 0.05;
        camera.position.lerp(targetPosition, lerpFactor);
        
        // Keep camera looking at center
        camera.lookAt(initialCameraTarget);
    }
    
    // Block movement with open palm (increased speed)
    if (controls.block && selectedBlock) {
        updateGestureIndicator('block');
        const rawX = (controls.block.x - 0.5) * 15;
        const rawY = (1 - controls.block.y) * 7.5;
        
        // Snap to grid
        const gridSize = 0.5;
        const targetX = Math.round(rawX / gridSize) * gridSize;
        const targetY = Math.round(rawY / gridSize) * gridSize;
        
        // Apply smooth block movement
        const lerpFactor = 0.1;
        selectedBlock.position.x += (targetX - selectedBlock.position.x) * lerpFactor;
        selectedBlock.position.y += (targetY - selectedBlock.position.y) * lerpFactor;
    }
    
    // Block rotation with two fingers (based on movement direction)
    if (controls.rotation && selectedBlock) {
        updateGestureIndicator('rotate');
        
        // Debug log to check what data we're receiving
        console.log('Rotation control data:', controls.rotation);
        
        // Only proceed if we have valid coordinates
        if (typeof controls.rotation.x === 'number' && typeof controls.rotation.y === 'number') {
            const currentX = controls.rotation.x;
            const currentY = controls.rotation.y;
            
            if (previousFingerPositions.x !== null) {
                // Calculate movement deltas
                const deltaX = currentX - previousFingerPositions.x;
                const deltaY = currentY - previousFingerPositions.y;
                
                // Simple rotation - left/right for Y rotation, up/down for X rotation
                const rotationSpeed = 2.0; // Reduced speed for more control
                selectedBlock.rotation.y += deltaX * rotationSpeed;
                selectedBlock.rotation.x += deltaY * rotationSpeed;
            }
            
            // Update previous positions
            previousFingerPositions.x = currentX;
            previousFingerPositions.y = currentY;
        }
    } else {
        // Reset previous positions when not rotating
        previousFingerPositions.x = null;
        previousFingerPositions.y = null;
    }
    
    // Block scaling with fist movement
    if (controls.scale && selectedBlock) {
        updateGestureIndicator('scale');
        const currentY = controls.scale.y;
        
        if (previousScaleY !== null) {
            const yDiff = previousScaleY - currentY; // Inverted so up = bigger
            const scaleFactor = 1 + (yDiff * 2); // Adjust sensitivity here
            
            // Apply scaling with limits
            const newScale = selectedBlock.scale.x * scaleFactor;
            if (newScale >= 0.1 && newScale <= 5.0) { // Limit scale between 0.1 and 5.0
                selectedBlock.scale.multiplyScalar(scaleFactor);
                selectedBlock.outline.scale.copy(selectedBlock.scale).multiplyScalar(1.1);
            }
        }
        previousScaleY = currentY;
    } else {
        previousScaleY = null;
    }
    
    // Reset indicator if no gesture is active
    if (!controls.camera && !controls.block && !controls.rotation && !controls.scale) {
        updateGestureIndicator(null);
    }
}

// Update gesture indicator function
function updateGestureIndicator(gesture) {
    if (!gesture) {
        gestureIndicator.textContent = '';
        gestureIndicator.className = 'gesture-indicator';
        return;
    }
    
    gestureIndicator.className = 'gesture-indicator active';
    switch (gesture) {
        case 'camera':
            gestureIndicator.textContent = '🎥 Camera Movement';
            break;
        case 'block':
            gestureIndicator.textContent = '✋ Block Movement';
            break;
        case 'rotate':
            gestureIndicator.textContent = '🔄 Block Rotation';
            break;
        case 'scale':
            gestureIndicator.textContent = '✊ Block Scaling';
            break;
    }
}

// Add hand tracking toggle button
const handTrackingBtn = document.createElement('button');
handTrackingBtn.className = 'tool-btn';
handTrackingBtn.innerHTML = 'Hand Control';
handTrackingBtn.addEventListener('click', () => {
    isHandTrackingEnabled = !isHandTrackingEnabled;
    handTrackingBtn.classList.toggle('active');
    
    if (isHandTrackingEnabled) {
        initializeHandTracking();
        controls.enabled = false; // Disable orbit controls
    } else {
        stopHandTracking();
        controls.enabled = true; // Re-enable orbit controls
    }
});

document.querySelector('.toolbar').appendChild(handTrackingBtn);


