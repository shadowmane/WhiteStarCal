-- Contact details on the pick lists, shown when hovering an item's Manufacturer, Location,
-- Department, or Owner, and a service record's provider.
-- * calibration_providers: a point of contact, and an outside provider's address.
-- * manufacturers: the service department's phone, email, and address.
-- * owners: email and department (an owner linked to a user account uses the account's).
-- * departments: a point of contact, one of the owners.
-- * locations and users: the department they belong to.
ALTER TABLE calibration_providers ADD COLUMN contact_name TEXT;
ALTER TABLE calibration_providers ADD COLUMN email TEXT;
ALTER TABLE calibration_providers ADD COLUMN address TEXT;
ALTER TABLE manufacturers ADD COLUMN phone TEXT;
ALTER TABLE manufacturers ADD COLUMN email TEXT;
ALTER TABLE manufacturers ADD COLUMN address TEXT;
ALTER TABLE owners ADD COLUMN email TEXT;
ALTER TABLE owners ADD COLUMN department_id INTEGER REFERENCES departments (id);
ALTER TABLE departments ADD COLUMN contact_owner_id INTEGER REFERENCES owners (id);
ALTER TABLE locations ADD COLUMN department_id INTEGER REFERENCES departments (id);
ALTER TABLE users ADD COLUMN department_id INTEGER REFERENCES departments (id);
