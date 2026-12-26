# Circuit Simulator Prompts

## Getting Started

This is my first semester project and I'm a complete beginner in programming. Look at my project PDF and tell me how I should work on it. Keep it simple.

### Result

Worked successfully: I got a roadmap showing what type of work I have to do and how much of it there is. It explained the main parts of the project in simple words and advised me to make it in stages.

## Stage 1: The screen

I want to make a circuit simulator website like in my picture. I don't know coding, so please do it for me and tell me how to open it. Put the parts list on the left, a big grid in the middle and the results on the right. On top I want Run, Animation and Dark/Light buttons. The dark/light button should work now. Make it look nice.

### 1st Bug

When I open the HTML file it only shows a blank white screen. Nothing is there. Please tell me why and fix it.

### Fix

I didn't save the file manually, that's why it was showing a white page. I saved it with Ctrl+S, refreshed the browser and then it worked.

### Result

Worked successfully: I got the HTML, CSS and JavaScript files with a parts list, a grid, a results side and the top buttons. At first it showed a white screen, which is explained above.

## Stage 2: Parts and wires

On the left I want battery (voltage source), current source, ground, resistor, capacitor, inductor, diode, LED, switch and wire, with their symbols. I should be able to drag them onto the grid, move them, turn them and zoom in and out. Now let me join the parts with wires. If two wires just cross they shouldn't connect, only if I put a dot there. I also want to be able to delete wires.

### Result

Worked successfully: I got parts that could be placed on the grid and removed, and wires to join them into a circuit. This gave me a simple circuit editor to build on.

## Stage 3: Right click

When I right click a part, show Edit, Rotate and Remove. In Edit I want to change the name and value, with OK and Cancel buttons. Nothing should change until I press OK.

### Result

Worked successfully: I got a menu that opens when I right click a part. I can change its name and value or remove it, and the values only change after I confirm them.

## Stage 4: Run button and results

When I press Run, name the points in the circuit Node A, B, C and so on, and calculate the real answers (no made up numbers). If I made the circuit wrong, tell me what's wrong in simple words and don't crash. If some part can't be calculated yet, just tell me. Show a table on the right with each part's name, voltage, current and power. Under it, show another table with the node voltages. If I change the circuit, tell me to press Run again.

### Result

Worked successfully: I got labelled nodes and a solved circuit using nodal analysis when I press Run. The right side shows the voltage, current and power of the parts, with a separate table for node voltages.

## Stage 5: Animation

When I press Animation, show small white dots moving on the wires the way the current goes. Make sure I can see them in light mode too. I should be able to turn it off.

### 2nd Bug

The dots in the animation are not moving in the right direction. Please fix it so they go the same way as the current.

### Fix

The dots were not following the sign of the calculated current. The AI changed the code so the dots move from + to - through the outside circuit and reverse when the current is negative.

### Result

Worked successfully: I got white dots moving along the wires that can be turned on and off. Their direction was wrong at first, which is explained above.

## Stage 6: Rotate, Delete, Undo and Save/Load

Check if my project can Rotate, Delete, Undo, and Save then Load a circuit (same circuit, same answer). If something is missing, add it. If it already works, don't change it.

### 3rd Bug

The Delete key only removed wires. A selected part could only be removed from the right-click menu.

### Fix

The AI made the Delete key remove the selected part too. Rotate already worked, so it was left alone.

### Result

Added, not yet tested in a browser: Undo and Redo buttons (Ctrl+Z and Ctrl+Y), a Save button that downloads the circuit as a file and a Load button that brings back the same circuit. If the circuit had been run before saving, it runs again after loading, so the answer is the same.

## Stage 7: Switch while running

A switch should be open = 0 mA and closed = 6 mA, and it should flip while the circuit is running.

### Result

Added, not yet tested in a browser: when I open or close a switch after pressing Run, the circuit is solved again right away and the tables and the animation change by themselves. I don't have to press Run again.

## Stage 8: Live voltage and current labels

Make the animation dots show direction and move faster for more current. Also show live voltage and current labels on the parts.

### Result

Added, not yet tested in a browser: the dots already moved the right way and faster for more current, so only the labels were new. After Run, each part shows a small label like "5 V · 6 mA". The labels update on every run and disappear when I change the circuit.

## Stage 9: Power table

Add a power table as an extra. Don't show it under the other tables straight away. Show it below a line only when I click "Show power table".

### Result

Added, not yet tested in a browser: below the Node Voltages table there is a line and a "Show power table" button. The table with each part's power, and whether it absorbs or supplies, only shows after I click it. I can click again to hide it.
