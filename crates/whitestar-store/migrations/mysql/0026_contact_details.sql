-- Contact details on the pick lists, shown when hovering an item's Manufacturer, Location,
-- Department, or Owner, and a service record's provider.
-- * calibration_providers: a point of contact, and an outside provider's address.
-- * manufacturers: the service department's phone, email, and address.
-- * owners: email and department (an owner linked to a user account uses the account's).
-- * departments: a point of contact, one of the owners.
-- * locations and users: the department they belong to.
ALTER TABLE calibration_providers ADD COLUMN contact_name MEDIUMTEXT NULL;
ALTER TABLE calibration_providers ADD COLUMN email MEDIUMTEXT NULL;
ALTER TABLE calibration_providers ADD COLUMN address MEDIUMTEXT NULL;
ALTER TABLE manufacturers ADD COLUMN phone MEDIUMTEXT NULL;
ALTER TABLE manufacturers ADD COLUMN email MEDIUMTEXT NULL;
ALTER TABLE manufacturers ADD COLUMN address MEDIUMTEXT NULL;
ALTER TABLE owners ADD COLUMN email MEDIUMTEXT NULL;
ALTER TABLE owners ADD COLUMN department_id BIGINT NULL;
ALTER TABLE owners ADD CONSTRAINT fk_owners_department_id FOREIGN KEY (department_id) REFERENCES departments (id);
ALTER TABLE departments ADD COLUMN contact_owner_id BIGINT NULL;
ALTER TABLE departments ADD CONSTRAINT fk_departments_contact_owner_id FOREIGN KEY (contact_owner_id) REFERENCES owners (id);
ALTER TABLE locations ADD COLUMN department_id BIGINT NULL;
ALTER TABLE locations ADD CONSTRAINT fk_locations_department_id FOREIGN KEY (department_id) REFERENCES departments (id);
ALTER TABLE users ADD COLUMN department_id BIGINT NULL;
ALTER TABLE users ADD CONSTRAINT fk_users_department_id FOREIGN KEY (department_id) REFERENCES departments (id);
