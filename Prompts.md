# Circuit Simulator AI Agent Prompt

## Original Prompt (Initial Request)

> Make the prompt more efficient so that it makes any AI agent do work
> more precisely with no bugs.
>
> I want to make a circuit simulator in which I can grab some components
> from the left table as shown in the picture and put them on a grid,
> with a bar at the top that shows a Run button, an Animation button
> (that shows the flow of current by small white dots moving in that
> direction), and a button that switches between dark and light mode.
>
> When I right-click on a component present on the grid, it should show
> an option to remove the component. When I press Run, it should
> automatically label all the nodes in the circuit (Node A, B, C, etc.).
> After pressing Run, the right side should show a table with the values
> of voltages and currents through the components. The node voltages
> should have a separate table at the end of this table.
>
> When I have placed a component on the grid and right-click it, it
> should show options to change the name of the component, change the
> value of the component, and remove the component. There should be an
> OK or Apply button to confirm the changes to that component.

------------------------------------------------------------------------

# AI Agent Prompt: Build a Functional Circuit Simulator Web Application

## 1. Project Overview

Build a fully functional, interactive **Circuit Simulator Web
Application** using HTML, CSS, and JavaScript.

The application's user interface must closely follow the layout shown in
my attached hand-drawn reference image.

The application should allow users to:

-   Select electrical components from a component library.
-   Place components on a grid-based circuit workspace.
-   Connect components using wires.
-   Edit, rename, and remove components.
-   Run circuit simulations.
-   View calculated voltages and currents.
-   Animate the flow of current through the circuit.
-   Switch between dark mode and light mode.

**Do not create a static mockup. Every button and feature must work
correctly.**

------------------------------------------------------------------------

## 2. User Interface Layout

Design the application with three main sections.

### A. Left Sidebar --- Component Library

Create a fixed-width sidebar on the left side of the screen. It must
contain two sections.

**Sources**

-   DC Voltage Source
-   DC Current Source
-   Ground

**Components**

-   Resistor
-   Capacitor
-   Inductor
-   Diode
-   LED
-   Switch
-   Wire

Each component should:

-   Have a recognizable electrical symbol.
-   Be displayed with its name.
-   Be draggable onto the circuit grid.
-   Also be selectable by clicking and then placing it on the grid.

The library must remain accessible while building the circuit.

### B. Center Section --- Circuit Workspace

Create a large grid-based workspace in the center of the application.

Requirements:

-   The grid must have evenly spaced cells.
-   Components should snap to the grid.
-   Components should be movable after placement.
-   Components should be rotatable.
-   Wires should connect components through their terminals.
-   The workspace should support zooming and panning.
-   Components must not disappear or overlap unexpectedly.
-   The workspace should occupy most of the available screen space.

Use proper electrical symbols rather than simple text labels.

### C. Right Sidebar --- Simulation Results

Create a results panel on the right side of the application. It should
display simulation results after the user presses the Run button.

**Component Results Table**

  -----------------------------------------------------------------------
  Component   Name            Voltage (V)     Current (A)       Power (W)
  ----------- ----------- --------------- --------------- ---------------
  Each        Its              Calculated      Calculated      Calculated
  component   assigned            voltage         current           power
              name                                        

  -----------------------------------------------------------------------

Each row should represent a component in the circuit.

**Node Voltage Table**

Display a separate node voltage table at the bottom of the results
panel.

  Node                            Voltage (V)
  ---------------------- --------------------
  Node A, Node B, etc.     Calculated voltage

The node voltage table must automatically update whenever a new
simulation is performed.

The results panel should be scrollable if the number of components or
nodes exceeds the available space.

------------------------------------------------------------------------

## 3. Top Toolbar

Create a toolbar at the top of the application with the following
buttons.

### Run Button

When clicked:

1.  Validate the circuit connections.
2.  Detect all electrical nodes.
3.  Automatically assign node labels such as Node A, Node B, Node C,
    Node D, and so on.
4.  Identify the reference ground node.
5.  Calculate the circuit's electrical values.
6.  Display component voltages, currents, and powers in the results
    table.
7.  Display node voltages in the separate node voltage table.
8.  Show appropriate error messages if the circuit is invalid.

The Run button must perform a real simulation, not display hardcoded or
random values.

### Animation Button

When activated:

-   Small white dots should move along the wires.
-   The dots should represent the direction of conventional current.
-   The dots should move continuously along connected wires.
-   The direction of movement must correspond to the simulated current
    direction.
-   The animation must only operate when the circuit has valid
    simulation results.
-   Current should not be animated through disconnected or invalid
    paths.
-   The animation should be toggleable on and off.
-   Animation should stop when the circuit is modified or when the
    simulation is invalidated.

The animation should look smooth and visually appealing.

### Dark Mode / Light Mode Button

Add a theme toggle button.

**Light mode**

-   White or light gray background.
-   Dark text.
-   Clearly visible grid.
-   Clean and professional appearance.

**Dark mode**

-   Dark background.
-   Light text.
-   Visible grid.
-   Components and wires must remain easy to see.

The theme must apply consistently to the entire application, including
the component library, workspace, toolbar, context menus, modals, and
results tables.

------------------------------------------------------------------------

## 4. Component Right-Click Context Menu

When a user right-clicks on any component placed on the grid, display a
context menu near the component.

The context menu must contain:

1.  Edit Component
2.  Rotate Component
3.  Remove Component

### Edit Component

When the user clicks Edit Component, open a modal dialog.

The modal must allow the user to:

-   Change the component name.
-   Change the component's electrical value.
-   Change its unit, where applicable.
-   Change other relevant component properties.

Examples:

**Resistor**

-   Name: R1
-   Resistance: 1000
-   Unit: Ohm (Ω)

**Voltage source**

-   Name: V1
-   Voltage: 5
-   Unit: Volt (V)

**Capacitor**

-   Name: C1
-   Capacitance: 100
-   Unit: μF

The modal must contain:

-   An input field for the component name.
-   An input field for the component value.
-   A unit selector where applicable.
-   An Apply button.
-   A Cancel button.

When Apply is clicked:

-   Validate all entered values.
-   Save the changes to the selected component.
-   Update its displayed name and value.
-   Close the modal.
-   Mark previous simulation results as outdated.
-   Require the user to run the simulation again.

The component must not be modified until the user presses Apply.

When Cancel is clicked:

-   Close the modal.
-   Discard all unsaved changes.

### Remove Component

When the user clicks Remove Component:

-   Remove the selected component from the workspace.
-   Remove or appropriately update its associated wires.
-   Update the circuit connections.
-   Mark simulation results as outdated.

------------------------------------------------------------------------

## 5. Wire Connection System

Implement a functional wire connection system.

Requirements:

-   Every electrical component must have visible terminals.
-   Users should be able to connect terminals by drawing wires.
-   Wires should snap to the grid.
-   Users should be able to connect multiple components together.
-   Wire junctions must be electrically recognized.
-   Crossing wires must not automatically become connected unless a
    junction is explicitly created.
-   Users should be able to remove wires.
-   Users should be able to select wires.
-   The application must correctly detect connected and disconnected
    nodes.

The wire connection system must be electrically functional, not just
visually drawn.

------------------------------------------------------------------------

## 6. Circuit Simulation Engine

Implement a real DC circuit simulation engine using JavaScript.

Use an appropriate mathematical method, such as **Modified Nodal
Analysis (MNA)**, to calculate circuit values.

The simulator should initially support:

-   Resistors
-   DC Voltage Sources
-   DC Current Sources
-   Ground
-   Switches

Also include capacitors, inductors, diodes, and LEDs in the component
library, but only enable simulation for them when their required
mathematical models are implemented.

For DC steady-state simulation:

-   Capacitors should be treated as open circuits.
-   Inductors should be treated as ideal short circuits.

Use appropriate mathematical models for supported components.

The simulation must calculate:

-   Node voltages.
-   Component voltages.
-   Component currents.
-   Component powers.

Use consistent voltage polarity and current direction conventions.

The simulator must not produce fake, random, or hardcoded results.

### Error Handling

Display clear error messages for:

-   Missing ground/reference node.
-   Floating or disconnected circuits.
-   Short circuits involving ideal voltage sources.
-   Invalid component values.
-   Incomplete wire connections.
-   Singular or unsolvable circuit equations.

Do not crash the application when the circuit is invalid.

------------------------------------------------------------------------

## 7. Automatic Node Labeling

When the user clicks Run:

-   Automatically detect all electrically connected nodes.
-   Assign labels in alphabetical order, such as Node A, Node B, Node C,
    etc.
-   Treat all connected wire segments and component terminals as part of
    the same electrical node.
-   Use one node as the reference ground node.
-   Display the node labels on the circuit workspace.
-   Display the corresponding node voltages in the Node Voltage Table.

Node labels must be generated dynamically based on the actual circuit
topology.

Do not assign node labels based only on component placement or grid
coordinates.

------------------------------------------------------------------------

## 8. User Experience Requirements

The application must provide:

-   Smooth drag-and-drop functionality.
-   Grid snapping.
-   Component rotation.
-   Component editing.
-   Component removal.
-   Wire drawing and removal.
-   Zoom and pan.
-   Responsive layout.
-   Smooth animations.
-   Clear visual feedback.
-   Tooltips where useful.
-   Confirmation or error messages where appropriate.

The design should look like a professional engineering tool, not a basic
student HTML page.

Use a clean, modern interface with consistent spacing, typography,
borders, and icons.

------------------------------------------------------------------------

## 9. Technical Requirements

Use the following technologies:

-   HTML5 for structure.
-   CSS3 for styling.
-   JavaScript for application logic and simulation.

If a suitable framework or library is already present in the project,
inspect it and use it appropriately rather than replacing the entire
project.

Keep the code organized and maintainable.

Suggested file structure:

-   `index.html`
-   `style.css`
-   `script.js`
-   `simulation.js`
-   `components.js`
-   `wiring.js`

You may create additional files if required.

Each file must have a clear responsibility.

Avoid:

-   Unnecessary duplicate code.
-   Global variables where avoidable.
-   Hardcoded simulation results.
-   Placeholder buttons.
-   Fake circuit connections.
-   Unimplemented features presented as functional.
-   Unnecessary external dependencies.

------------------------------------------------------------------------

## 10. Testing and Bug Prevention

Before considering the project complete, test:

1.  Placing components on the grid.
2.  Moving and rotating components.
3.  Right-clicking components.
4.  Editing component names and values.
5.  Applying and canceling changes.
6.  Removing components.
7.  Creating and removing wires.
8.  Node detection.
9.  Running a valid circuit.
10. Invalid circuit handling.
11. Current animation.
12. Switching between dark and light mode.
13. Whether the results tables update correctly.
14. Whether simulation results become outdated after circuit changes.

Use the following circuit as a basic correctness test:

A 5 V DC voltage source connected in series with a 1 kΩ resistor and
ground.

**Expected results:**

-   Current through the resistor: 5 mA.
-   Voltage across the resistor: 5 V.
-   Resistor power: 25 mW.

Use this circuit to verify that the simulation engine is calculating
correct values.

Fix any bugs discovered during testing.

------------------------------------------------------------------------

## 11. Development Instructions for the AI Agent

Before writing code:

1.  Inspect all existing project files.
2.  Understand the current project structure.
3.  Identify the existing technologies and dependencies.
4.  Preserve any working functionality.
5.  Plan the implementation in logical stages.

Then implement the application.

Do not merely explain what code should be written. Actually create and
modify the project files.

Do not stop after building the user interface.

Implement the core functionality, test it, and fix errors.

If a feature is too complex to implement immediately, clearly identify
it and do not pretend that it works.

Do not unnecessarily rewrite the entire project if only a few files need
modification.

After implementation:

-   Verify that the application runs.
-   Check for JavaScript errors.
-   Fix broken functionality.
-   Explain how to launch the application in VS Code.

## Final Goal

Build a fully interactive, visually polished, and mathematically
reliable circuit simulator that follows the layout of my attached
hand-drawn reference image.

The application should allow a user to build a circuit visually, edit
its components, run a simulation, automatically identify its nodes, view
calculated electrical values, and animate the flow of current.

**Prioritize functional correctness, reliable circuit simulation, clean
architecture, and a user-friendly interface over unnecessary visual
effects.**
