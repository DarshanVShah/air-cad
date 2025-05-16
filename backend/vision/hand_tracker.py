import cv2
import mediapipe as mp
import math
import numpy as np

class HandTracker:
    def __init__(self):
        self.mp_hands = mp.solutions.hands
        self.hands = self.mp_hands.Hands(
            static_image_mode=False,
            max_num_hands=2,
            min_detection_confidence=0.5,
            min_tracking_confidence=0.5
        )
        self.timestamp = 0

    def calculate_distance(self, point1, point2):
        """Calculate distance between two 3D points"""
        return math.sqrt((point1['x'] - point2['x'])**2 + 
                        (point1['y'] - point2['y'])**2 + 
                        (point1['z'] - point2['z'])**2)

    def is_finger_extended(self, tip_idx, pip_idx, landmarks):
        """Check if a finger is extended by comparing distances"""
        tip = landmarks[tip_idx]
        pip = landmarks[pip_idx]
        wrist = landmarks[0]
        
        tip_to_wrist = self.calculate_distance(tip, wrist)
        pip_to_wrist = self.calculate_distance(pip, wrist)
        
        return tip_to_wrist > pip_to_wrist

    def detect_gestures(self, landmarks):
        """Detect gestures from hand landmarks"""
        if not landmarks:
            return None
        
        # Finger indices
        finger_indices = {
            'thumb': [4, 3],    # tip, pip
            'index': [8, 6],
            'middle': [12, 10],
            'ring': [16, 14],
            'pinky': [20, 18]
        }
        
        # Check each finger's extension
        fingers_extended = {
            finger: self.is_finger_extended(tip, pip, landmarks)
            for finger, (tip, pip) in finger_indices.items()
        }
        
        # Calculate palm center (using base of fingers)
        palm_center = {
            'x': sum(landmarks[i]['x'] for i in [5, 9, 13, 17]) / 4,
            'y': sum(landmarks[i]['y'] for i in [5, 9, 13, 17]) / 4,
            'z': sum(landmarks[i]['z'] for i in [5, 9, 13, 17]) / 4
        }
        
        # Detect gestures
        gestures = {
            'single_finger': fingers_extended['index'] and not any(fingers_extended[f] for f in ['middle', 'ring', 'pinky']),
            'open_palm': all(extended for finger, extended in fingers_extended.items() if finger != 'thumb'),
            'two_fingers': fingers_extended['index'] and fingers_extended['middle'] and 
                         not fingers_extended['ring'] and not fingers_extended['pinky'],
            'fist': not any(fingers_extended.values())  # No fingers extended = fist
        }
        
        # Calculate control values
        controls = {
            'camera': {
                'x': landmarks[8]['x'],  # Index finger tip for camera control
                'y': landmarks[8]['y'],
                'z': landmarks[8]['z']
            } if gestures['single_finger'] else None,
            'block': {
                'x': palm_center['x'],  # Palm center for block movement
                'y': palm_center['y']
            } if gestures['open_palm'] else None,
            'rotation': {
                'angle': math.atan2(landmarks[12]['y'] - landmarks[8]['y'],
                                  landmarks[12]['x'] - landmarks[8]['x'])  # Two-finger rotation angle
            } if gestures['two_fingers'] else None,
            'scale': {
                'y': palm_center['y']  # Use palm center Y position for scaling
            } if gestures['fist'] else None
        }
        
        return {
            'gestures': gestures,
            'controls': controls
        }

    def process_frame(self, frame):
        """Process a video frame and detect hands"""
        # Convert the frame to RGB
        frame_rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
        
        # Process the frame and detect hands
        self.timestamp += 1
        results = self.hands.process(frame_rgb)
        
        response_data = {
            'hands': [],
            'gestures': []
        }
        
        if results.multi_hand_landmarks:
            for hand_landmarks_obj in results.multi_hand_landmarks:
                landmarks = []
                for landmark in hand_landmarks_obj.landmark:
                    landmarks.append({
                        'x': landmark.x,
                        'y': landmark.y,
                        'z': landmark.z
                    })
                
                # Detect gestures for this hand
                gesture_data = self.detect_gestures(landmarks)
                
                response_data['hands'].append(landmarks)
                response_data['gestures'].append(gesture_data)
        
        return response_data, results.multi_hand_landmarks
